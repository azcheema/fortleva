import { ChevronLeftIcon, ChevronRightIcon, CoinsIcon, DownloadIcon, FileTextIcon } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import { authorizedCodes } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { DataTable, EmptyState, MetricTile, ProgressMeter, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { resolveTimeZone } from "@/i18n/resolve";
import { localDateString } from "@/lib/duration";
import { dayText, formatAmounts, formatDurationSeconds, formatMoney } from "@/lib/format";
import { isIsoDate, monthContaining } from "@/lib/week";
import { requireTenantContext } from "@/members/tenant-context";
import { getProjectBudget, projectRollup, type Amounts, type RollupLine } from "@/modules/time";
import { readPreferences } from "@/preferences/service";

import { CurrencyNotice } from "../currency-notice";
import { loadProject } from "../data";
import { NoTimeInPeriod } from "./no-time";
import { BudgetCard } from "./budget-card";

/**
 * /projects/[key]/time (UI.md §3.1; PLAN.md 2T screens): a month range,
 * the totals strip (logged / billable / value / estimate), the budget
 * burn, and the flat rollups — by member (× ISO week), by task/epic, by
 * agreement, by work type. time:view_team + scope; money columns only
 * with rate:view_bill, one amount per currency the hours were priced in
 * (never the project's by assumption — slice 141); cost never here (the
 * finance page is separate).
 * Reports (D3) live in the sub-view.
 */
export default async function ProjectTimePage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { key } = await params;
  const project = await loadProject(key);
  const { membership, actor } = await requireTenantContext();
  const ctx = { tenantId: membership.tenantId, actor };
  const t = await getTranslations("projects.time");
  const tCommon = await getTranslations("common");
  const locale = await getLocale();
  const timezone = await resolveTimeZone();
  const sp = await searchParams;
  const prefs = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
    readPreferences(tx, membership.tenantId),
  );
  const today = localDateString(new Date(), timezone);
  const month = monthContaining(today);
  const range = { from: isIsoDate(sp.from) ? sp.from : month.from, to: isIsoDate(sp.to) ? sp.to : month.to };

  let rollup: Awaited<ReturnType<typeof projectRollup>> | null = null;
  let budget: Awaited<ReturnType<typeof getProjectBudget>> = null;
  let canManageBudget = false;
  try {
    rollup = await projectRollup(ctx, project.id, range);
    try {
      budget = await getProjectBudget(ctx, project.id);
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
    }
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
  }
  // Held, not exercised: the controls show for holders; the route / action re-checks on use.
  let canExport = false;
  let canTrack = false;
  if (rollup) {
    // One resolution for both codes, not two `isAuthorized` legs of a
    // `Promise.all` on one connection (AGENTS.md's trap).
    const held = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
      authorizedCodes(tx, actor, ["budget:manage", "time:export", "time:track"]),
    );
    canManageBudget = held.has("budget:manage");
    canExport = held.has("time:export");
    canTrack = held.has("time:track");
  }

  if (!rollup) {
    return (
      <SectionCard>
        <EmptyState variant="forbidden" title={tCommon("forbiddenTitle")} body={t("noPermission")} />
      </SectionCard>
    );
  }

  const fmt = (seconds: number) => formatDurationSeconds(locale, seconds, prefs.durationStyle);
  const worth = (amounts: Amounts | null) => formatAmounts(locale, amounts ?? [], rollup.billingCurrency);
  // A money budget is in the currency it was SET in, whatever the project is billed in today.
  const budgetMoney = (amount: string | null) =>
    amount !== null && budget?.budget.currency ? formatMoney(locale, Number(amount), budget.budget.currency) : null;
  const weeks = [...new Set(rollup.byMember.flatMap((m) => Object.keys(m.weeks)))].sort();
  const prevMonth = monthContaining(shiftMonth(range.from, -1));
  const nextMonth = monthContaining(shiftMonth(range.from, 1));
  const estimateSeconds = rollup.totals.estimateMinutes !== null ? rollup.totals.estimateMinutes * 60 : null;
  // The estimate is the whole project's, so what is taken off it is every hour on a task that is still there, or on none,
  // whatever the month on the screen (slice 154).
  const remaining = estimateSeconds !== null ? Math.max(0, estimateSeconds - rollup.totals.loggedEver) : null;

  // Nobody logged anything in the period: one box says so, not five cards (slice 150).
  const noTime = rollup.byMember.length === 0 && rollup.byItem.length === 0;

  // A render helper, not a component: called as a function so React keeps no state for it.
  const lineTable = (title: string, lines: RollupLine[], labelHeader: string) => (
    <SectionCard title={title} contentClassName="p-0">
      {lines.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t("noRows")}</p>
      ) : (
        <DataTable flush density="compact" scrollLabel={title}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{labelHeader}</TableHead>
                <TableHead className="w-[10ch] text-right">{t("columns.hours")}</TableHead>
                <TableHead priority="medium" className="w-[10ch] text-right">{t("columns.billable")}</TableHead>
                {rollup.totals.amounts !== null ? <TableHead priority="low" className="w-[14ch] text-right">{t("columns.value")}</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => (
                <TableRow key={l.key}>
                  <TableCell>{l.label || t("unassigned")}</TableCell>
                  <TableCell className="num text-right">{fmt(l.seconds)}</TableCell>
                  <TableCell priority="medium" className="num text-right text-muted-foreground">{fmt(l.billableSeconds)}</TableCell>
                  {rollup.totals.amounts !== null ? (
                    // `whitespace-normal`: two currencies take a line each instead of widening the column.
                    <TableCell priority="low" className="num text-right whitespace-normal text-muted-foreground">{worth(l.amounts)}</TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataTable>
      )}
    </SectionCard>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("range", { from: dayText(locale, range.from), to: dayText(locale, range.to) })}</p>
        {/* Six controls: they must wrap on a 390 px phone (the visual sweep's overflow audit caught the unwrapped row). */}
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="icon-sm" aria-label={t("prevMonth")}>
            <Link href={`/projects/${project.key}/time?from=${prevMonth.from}&to=${prevMonth.to}`}>
              <ChevronLeftIcon aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href={`/projects/${project.key}/time`}>{t("thisMonth")}</Link>
          </Button>
          <Button asChild variant="outline" size="icon-sm" aria-label={t("nextMonth")}>
            <Link href={`/projects/${project.key}/time?from=${nextMonth.from}&to=${nextMonth.to}`}>
              <ChevronRightIcon aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href={`/projects/${project.key}/time/reports`}>
              <FileTextIcon aria-hidden="true" />
              {t("reportsLink")}
            </Link>
          </Button>
          {/* The finance sub-view (UI.md §3.1): value for rate:view_bill holders — exactly when amounts are non-null here. */}
          {rollup.totals.amounts !== null ? (
            <Button asChild variant="outline" size="sm" data-testid="time-money-link">
              <Link href={`/projects/${project.key}/money?from=${range.from}&to=${range.to}`}>
                <CoinsIcon aria-hidden="true" />
                {t("moneyLink")}
              </Link>
            </Button>
          ) : null}
          {canExport ? (
            // A download, not a navigation: a plain anchor to the CSV route (raw hours; rate/amount columns with rate:view_bill; never cost).
            <Button asChild variant="outline" size="sm" title={t("exportCsvTitle")}>
              <a href={`/projects/${project.key}/time/export?from=${range.from}&to=${range.to}`} data-testid="project-time-export-csv">
                <DownloadIcon aria-hidden="true" />
                {t("exportCsv")}
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      {/* An amount does not break, and "SEK 12,800.00" is wider than half a phone or a quarter of a small
          laptop: it has a phone's whole row, and the four stand side by side from `xl`. */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricTile label={t("tiles.logged")} value={fmt(rollup.totals.seconds)} />
        <MetricTile label={t("tiles.billable")} value={fmt(rollup.totals.billableSeconds)} />
        {rollup.totals.amounts !== null ? (
          <MetricTile label={t("tiles.value")} value={worth(rollup.totals.amounts)} className="col-span-2 sm:col-span-1" />
        ) : (
          <MetricTile label={t("tiles.nonBillable")} value={fmt(rollup.totals.seconds - rollup.totals.billableSeconds)} />
        )}
        <MetricTile
          label={t("tiles.estimateRemaining")}
          value={remaining !== null ? fmt(remaining) : "—"}
          delta={remaining !== null ? t("tiles.wholeProject") : undefined}
          className={rollup.totals.amounts !== null ? "col-span-2 sm:col-span-1" : undefined}
        />
      </div>

      <CurrencyNotice
        amounts={rollup.totals.amounts}
        billingCurrency={rollup.billingCurrency}
        clientSeesAmounts={project.hoursSharingMode === "BILLABLE_AMOUNT"}
        archived={project.status === "ARCHIVED"}
      />

      {budget ? (
        <SectionCard
          title={t("budget.title")}
          description={t("budget.description", { kind: t(`budget.kinds.${budget.budget.kind}`), period: t(`budget.periods.${budget.budget.period}`) })}
        >
          <ProgressMeter
            value={budget.budget.kind === "HOURS" ? budget.burn.seconds / 3600 : Number(budget.burn.amount ?? 0)}
            total={Number(budget.budget.amount)}
            label={t("budget.burn", {
              used:
                budget.budget.kind === "HOURS"
                  ? fmt(budget.burn.seconds)
                  : (budgetMoney(budget.burn.amount) ?? "—"),
              total:
                budget.budget.kind === "HOURS"
                  ? fmt(Number(budget.budget.amount) * 3600)
                  : (budgetMoney(budget.budget.amount) ?? budget.budget.amount),
              percent: String(budget.burn.percent),
            })}
          />
          {budget.burn.otherCurrencySeconds > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground" data-testid="budget-other-currency">
              {t("budget.otherCurrency", { hours: fmt(budget.burn.otherCurrencySeconds) })}
            </p>
          ) : null}
        </SectionCard>
      ) : null}
      {canManageBudget ? (
        <BudgetCard
          projectId={project.id}
          projectKey={project.key}
          budget={budget?.budget ?? null}
          // The budget being edited says its own currency (an hours budget has none); a new one is set in the project's.
          currency={budget ? budget.budget.currency : rollup.billingCurrency}
        />
      ) : null}

      {noTime ? (
        <NoTimeInPeriod page="time" myTime={canTrack && project.status !== "ARCHIVED"} />
      ) : (
        <>
          <SectionCard title={t("byMember.title")} contentClassName="p-0">
            {rollup.byMember.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">{t("noRows")}</p>
            ) : (
              <DataTable flush density="compact" scrollLabel={t("byMember.title")}>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("columns.member")}</TableHead>
                      {weeks.map((w) => (
                        <TableHead key={w} priority="low" className="num text-right">
                          {w.slice(5)}
                        </TableHead>
                      ))}
                      <TableHead className="w-[10ch] text-right">{t("columns.hours")}</TableHead>
                      {rollup.totals.amounts !== null ? <TableHead priority="medium" className="w-[14ch] text-right">{t("columns.value")}</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rollup.byMember.map((m) => (
                      <TableRow key={m.key}>
                        <TableCell>{m.label}</TableCell>
                        {weeks.map((w) => (
                          <TableCell key={w} priority="low" className="num text-right text-muted-foreground">
                            {m.weeks[w] ? fmt(m.weeks[w]) : "—"}
                          </TableCell>
                        ))}
                        <TableCell className="num text-right font-semibold">{fmt(m.seconds)}</TableCell>
                        {rollup.totals.amounts !== null ? (
                          <TableCell priority="medium" className="num text-right whitespace-normal text-muted-foreground">{worth(m.amounts)}</TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </DataTable>
            )}
          </SectionCard>

          {lineTable(t("byItem.title"), rollup.byItem, t("columns.task"))}
          {lineTable(t("byEpic.title"), rollup.byEpic, t("columns.epic"))}
          {lineTable(t("byAgreement.title"), rollup.byAgreement, t("columns.agreement"))}
          {lineTable(t("byWorkType.title"), rollup.byWorkType, t("columns.workType"))}
        </>
      )}
    </div>
  );
}

/** First day of the month `delta` months away from `isoDate`'s month. */
const shiftMonth = (isoDate: string, delta: number): string => {
  const [y, m] = isoDate.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
};

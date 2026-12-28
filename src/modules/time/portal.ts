import { DEFAULT_TIMEZONE } from "@/i18n/config";
import { isoDateOf, localDateString } from "@/lib/duration";
import { AuthzError } from "@/authz/errors";
import { authorizePortal, withPortalRead, type PortalPrincipal } from "@/portal";

import { mergeAmounts, money, oneAmount } from "./amounts";
import type { BudgetPeriod } from "./budgets";
import type { ReportGroupBy, ReportSnapshot } from "./reports";

/**
 * THE HOURS & RETAINER WIDGET (Phase 3; UI.md §4 item 7; DATA_MODEL
 * §6.15) — the portal's ONE live time surface, and the published time
 * reports beside it (D3), both under `portal.hours.view`: PRIMARY only,
 * riding on the `time` module (AUTHZ.md §8).
 *
 * WHAT IS READ AND WHY IT IS SAFE. `project_time_summary` is the
 * physical class-B table the entry transaction recomputes per (project,
 * month) — NO MEMBER COLUMN BY CONSTRUCTION, so a per-member breakdown
 * cannot reach a contact-selectable row whatever this code does. Its
 * `visibility` is trigger-derived from `Project.hoursSharingMode`
 * (CLIENT_VISIBLE iff ≠ NONE) and its money columns are nulled at the
 * database unless the mode is BILLABLE_AMOUNT — so `portal_gate` (the
 * three-term form) hands a contact a month row only when the agency
 * shares hours at all, and the amount columns only when it shares
 * amounts. The `where` below restates every term as defence in depth
 * and adds the one the policy does not carry: the project's archive.
 * `time_entry` is class A and is never touched here — the widget reads
 * SUMS, never rows, which is the whole reason the table exists (§11's
 * "ProjectTimeSummary as a SQL view" rejection).
 *
 * WHAT THE WIDGET SAYS: the reader's current month, everything to date,
 * the shared budget as a FACT, and a month-by-month table. It is the
 * live twin of the hours block a published update freezes
 * (`computePortalSnapshot`, `update-metrics.ts`): same aggregate, same
 * budget rule, same vocabulary — so the post and the widget cannot
 * disagree on what a "billable second" is.
 *
 * THE BUDGET SAYS WHAT IT IS FOR (slice 154). The summary row carries the
 * ACTIVE budget's figure, whether it is for the whole project or for each
 * week, month, quarter or year, and — of that month's hours — those an HOURS
 * budget counts (restamped by trigger on every budget or mode change, and
 * every write to a budget makes or takes the current month's row, so one set
 * before the first entry has a row to ride on). Until then the figure stood alone beside
 * every hour ever logged, and 20 h a month read as 240 h of 20 h. What is
 * used is the months of the budget's CURRENT period added up: the same hours
 * as the agency's own burn (`budgetBurns`), non-billable ones only when the
 * budget counts them. A WEEKLY budget has no such sum — a week is no month's —
 * and a money one none either: the amounts stand beside it.
 *
 * AN AMOUNT IS IN THE CURRENCY ITS HOURS WERE PRICED IN, not in the
 * project's (slice 141, C116 (b)). The two can differ — the workspace's
 * rate in SEK behind a project billed in EUR — and this page once wrote
 * the project's beside the sum, so 900 kronor read as 900 euros. Each
 * figure carries its own currency; hours priced in several have NO figure
 * (null) and `amountsWithheld` says so: a client is never shown a sum of
 * two currencies. The agency's Time and Money tabs say it of the days they
 * are showing.
 *
 * "THIS MONTH" IS THE READER'S. The month is chosen by the reader's
 * clock and zone — the request's (`getTimeZone()`), pinned to the
 * product default on `/view-as` — while the rows' months come from the
 * entries' `local_date` in the tenant's zone. The two agree except in
 * the first hours of a month across a zone gap, which is the same
 * tolerance the header's "next milestone" accepts.
 *
 * PUBLISHED TIME REPORTS are the statement of record beside the
 * widget's ambient transparency (DATA_MODEL §6.15 D3). Their gate is
 * the FOUR-term one (`status = 'PUBLISHED'`) and has no hours-mode
 * term: a report is published by an explicit, audited act of a member
 * holding `time_report:publish`, and it shows whatever that member
 * previewed — with amounts iff the report was generated with them by a
 * member holding `rate:view_bill`. The snapshot is client-safe by
 * construction (no member key can exist; INTERNAL names folded at
 * generation), which is what makes it selectable here.
 */

/** Hours and, when the project shares amounts, what they are worth. */
type PortalHoursFigure = {
  readonly seconds: number;
  readonly billableSeconds: number;
  /**
   * `"1234.50"`, in `currency` — `"0.00"` when nothing is priced. Null when
   * the project shares hours only, or when these hours are priced in more
   * than one currency (`amountsWithheld`).
   */
  readonly amount: string | null;
  /** What `amount` is in. */
  readonly currency: string | null;
};

/** One month of the widget: "YYYY-MM", total seconds, of which billable, and the billed amount when shared. */
export type PortalHoursMonth = PortalHoursFigure & { readonly month: string };

export type PortalHoursLive = {
  readonly mode: "HOURS" | "BILLABLE_AMOUNT";
  /** The reader's current month — zeros when nothing was logged in it yet. */
  readonly thisMonth: PortalHoursMonth;
  /** Everything ever logged on the project, all months summed. */
  readonly toDate: PortalHoursFigure;
  /** The ACTIVE hours budget, in seconds, when shared (any mode but NONE). */
  readonly budgetSeconds: number | null;
  /** The ACTIVE money budget, when shared (BILLABLE_AMOUNT only), in the currency it was set in. */
  readonly budgetAmount: string | null;
  readonly budgetCurrency: string | null;
  /** What the shared budget is for — null when none is shared. */
  readonly budgetPeriod: BudgetPeriod | null;
  /** Of an hours budget: the seconds that count towards it in its current period. Null for a weekly one and for money. */
  readonly budgetUsedSeconds: number | null;
  /** True when that leaves out non-billable time of the period: the page then says why the two sums differ. */
  readonly budgetBillableOnly: boolean;
  /** The budget's first day (a `@db.Date`), when hours of the period before it are left out too; null otherwise. */
  readonly budgetFrom: Date | null;
  /** True when an amount is left out above because its hours are priced in more than one currency. */
  readonly amountsWithheld: boolean;
  /** Months with time logged, newest first, cut at `PORTAL_HOURS_MONTHS`. */
  readonly months: readonly PortalHoursMonth[];
  /** True when older months exist beyond the cut; `toDate` still counts them. */
  readonly truncated: boolean;
};

export type PortalTimeReport = {
  readonly id: string;
  readonly title: string;
  /** `@db.Date`s — format with `formatDay`. */
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly groupBy: ReportGroupBy;
  readonly totalSeconds: number;
  readonly billableSeconds: number;
  /** The report's own choice, made at generation by a member who could see amounts. */
  readonly billableAmount: string | null;
  readonly currency: string | null;
  readonly publishedAt: Date;
  /** The frozen lines, as `buildSnapshot` wrote them — the shape `ReportSnapshotTable` draws. */
  readonly snapshot: ReportSnapshot;
};

export type PortalHours = {
  /** Null when the project shares no hours (`hoursSharingMode = NONE`) — the widget is then not drawn. */
  readonly live: PortalHoursLive | null;
  /** The project's published reports, newest period first, cut at `PORTAL_REPORT_LIMIT`. */
  readonly reports: readonly PortalTimeReport[];
  /** True when older published reports exist beyond the cut. */
  readonly reportsTruncated: boolean;
};

/** The months the table shows; older ones are summed into "to date" and announced as such. */
export const PORTAL_HOURS_MONTHS = 12;

/** The most reports one project's list will show. */
export const PORTAL_REPORT_LIMIT = 24;

/**
 * One month row's amount. BOTH COLUMNS NULL IS THE DATABASE'S WORD for
 * "priced in more than one currency" (`project_billed_amount`): no figure.
 * An amount of nothing is a zero in the project's own currency, read off
 * the project and not the row, which was computed before any later change
 * of it.
 */
function monthAmount(
  row: { readonly billableAmount: { toString(): string } | null; readonly currency: string | null },
  billingCurrency: string | null,
): Pick<PortalHoursFigure, "amount" | "currency"> {
  if (row.billableAmount === null && row.currency === null) return { amount: null, currency: null };
  const amount = Number(row.billableAmount?.toString() ?? "0");
  return amount === 0 ? oneAmount([], billingCurrency) : { amount: money(amount), currency: row.currency };
}

/** The months (`YYYY-MM`) of the budget's period that `month` is in — null for a week, which no month row answers. */
function monthsOf(period: BudgetPeriod, month: string): ((other: string) => boolean) | null {
  const quarter = (m: string) => Math.floor((Number(m.slice(5, 7)) - 1) / 3);
  const year = month.slice(0, 4);
  switch (period) {
    case "NONE":
      return () => true;
    case "WEEKLY":
      return null;
    case "MONTHLY":
      return (other) => other === month;
    case "QUARTERLY":
      return (other) => other.startsWith(year) && quarter(other) === quarter(month);
    case "YEARLY":
      return (other) => other.startsWith(year);
  }
}

export async function readPortalHours(
  principal: PortalPrincipal,
  projectId: string,
  /** The reader's clock and zone — the request's (`getTimeZone()`), so View-as and the portal agree on "this month". */
  clock: { readonly now?: Date; readonly timeZone?: string } = {},
): Promise<PortalHours> {
  const now = clock.now ?? new Date();
  const timeZone = clock.timeZone ?? DEFAULT_TIMEZONE;
  const currentMonth = localDateString(now, timeZone).slice(0, 7);
  return withPortalRead(principal, async (tx) => {
    // The project ref proves, under `portal_gate` on `project`, that this
    // contact may read THIS project (client match + the portal switch) —
    // asked of the capability EVERY profile holds, so an out-of-scope
    // project, a switched-off one and a suspended contact are still
    // refused with the plane's own reasons.
    await authorizePortal(tx, principal, "portal.project.view", { kind: "project", projectId });
    // THE HOURS CAPABILITY, ASKED WITHOUT THROWING — `listPortalUpdates`'
    // rule for the same capability: `portal.hours.view` is PRIMARY only,
    // so for a collaborator the answer is "nothing here", decided in the
    // projection, not a refusal the page would log as a denial on every
    // visit (review, slice 71). The section is then absent, which is what
    // "no money to a collaborator" looks like. Anything but an AuthzError
    // still propagates.
    try {
      await authorizePortal(tx, principal, "portal.hours.view", { kind: "project", projectId });
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      return { live: null, reports: [], reportsTruncated: false };
    }

    // THE MODE, read off the project row the ref just proved readable.
    // Needed because a month whose hours are priced in several currencies has
    // a NULL amount (slice 141), as every month has in HOURS mode — and the
    // widget must say why there is no amount in one case and nothing about
    // money in the other. The archive term
    // is the projection's, as everywhere on this plane: an archived
    // project publishes nothing (founder decision, 2026-09-21).
    const project = await tx.project.findFirst({
      where: { tenantId: principal.tenantId, clientId: principal.clientId, id: projectId, portalEnabled: true, archivedAt: null },
      select: { hoursSharingMode: true, billingCurrency: true },
    });

    let live: PortalHoursLive | null = null;
    if (project && project.hoursSharingMode !== "NONE") {
      const mode = project.hoursSharingMode;
      // Tenant, client, visibility and the portal switch are
      // `portal_gate`'s (three-term form) under this principal; repeated
      // as defence in depth. No `take`: a project owns at most twelve
      // rows a year, and "to date" is the sum of every one of them.
      const rows = await tx.projectTimeSummary.findMany({
        where: {
          tenantId: principal.tenantId,
          clientId: principal.clientId,
          projectId,
          visibility: "CLIENT_VISIBLE",
          portalEnabled: true,
          project: { archivedAt: null },
        },
        select: {
          periodMonth: true,
          billableSeconds: true,
          nonBillableSeconds: true,
          billableAmount: true,
          currency: true,
          budgetSeconds: true,
          budgetAmount: true,
          budgetCurrency: true,
          budgetPeriod: true,
          budgetCountedSeconds: true,
          budgetBillableOnly: true,
          budgetFrom: true,
        },
        orderBy: [{ periodMonth: "desc" }],
      });
      const shares = mode === "BILLABLE_AMOUNT";
      const none = { amount: null, currency: null } as const;
      const all: PortalHoursMonth[] = rows.map((r) => ({
        month: isoDateOf(r.periodMonth).slice(0, 7),
        seconds: r.billableSeconds + r.nonBillableSeconds,
        billableSeconds: r.billableSeconds,
        // The column is nulled at the database outside BILLABLE_AMOUNT;
        // the mode check here is the same rule said twice.
        ...(shares ? monthAmount(r, project.billingCurrency) : none),
      }));
      // A zero row exists for a month a budget was written in before any
      // entry (`takeThisMonth` makes it so the budget has a row to ride);
      // it carries the budget, not a month worth listing.
      const months = all.filter((m) => m.seconds > 0);
      // "To date" is one figure over every month: none when a month has
      // none, and none when two months are in two currencies.
      const monthWithheld = shares && months.some((m) => m.amount === null);
      const total = monthWithheld
        ? none
        : oneAmount(
            mergeAmounts(
              months.map((m) =>
                m.amount !== null && m.currency !== null && Number(m.amount) !== 0 ? [{ currency: m.currency, amount: m.amount }] : [],
              ),
            ),
            project.billingCurrency,
          );
      const toDate: PortalHoursFigure = {
        seconds: months.reduce((s, m) => s + m.seconds, 0),
        billableSeconds: months.reduce((s, m) => s + m.billableSeconds, 0),
        ...(shares ? total : none),
      };
      const empty: PortalHoursMonth = {
        month: currentMonth,
        seconds: 0,
        billableSeconds: 0,
        ...(shares ? oneAmount([], project.billingCurrency) : none),
      };
      // The budget columns are restamped on EVERY row by the fan-out
      // triggers (`project_hours_sharing_fanout`,
      // `project_budget_summary_fanout`), so any row's answer is the
      // project's; the newest is read for the same reason "to date" is
      // summed rather than trusted — one row, one rule.
      const newest = rows[0] ?? null;
      const budgetSeconds = newest?.budgetSeconds ?? null;
      const budgetPeriod = budgetSeconds !== null || (shares && newest?.budgetAmount != null) ? (newest?.budgetPeriod ?? null) : null;
      const inPeriod = budgetSeconds !== null && budgetPeriod !== null ? monthsOf(budgetPeriod, currentMonth) : null;
      const counting = inPeriod === null ? [] : rows.filter((r) => inPeriod(isoDateOf(r.periodMonth).slice(0, 7)));
      const used = counting.reduce((s, r) => s + (r.budgetCountedSeconds ?? 0), 0);
      const billableOnly = newest?.budgetBillableOnly === true;
      const inMonths = counting.reduce((s, r) => s + r.billableSeconds + (billableOnly ? 0 : r.nonBillableSeconds), 0);
      live = {
        mode,
        thisMonth: months.find((m) => m.month === currentMonth) ?? empty,
        toDate,
        budgetSeconds,
        budgetAmount: shares && newest?.budgetAmount != null ? money(Number(newest.budgetAmount.toString())) : null,
        budgetCurrency: shares && newest?.budgetAmount != null ? newest.budgetCurrency : null,
        budgetPeriod,
        budgetUsedSeconds: inPeriod === null ? null : used,
        budgetBillableOnly: billableOnly && counting.some((r) => r.nonBillableSeconds > 0),
        // Its first day falls inside the period, and hours were logged before it.
        budgetFrom: used < inMonths ? (newest?.budgetFrom ?? null) : null,
        amountsWithheld: shares && toDate.amount === null,
        months: months.slice(0, PORTAL_HOURS_MONTHS),
        truncated: months.length > PORTAL_HOURS_MONTHS,
      };
    }

    // THE PUBLISHED REPORTS — sequential, after the summary read, on
    // the same connection (AGENTS.md's `Promise.all` trap). Tenant,
    // client, visibility, the switch and PUBLISHED are all the
    // four-term gate's; the archive term is ours.
    const reportRows = await tx.timeReport.findMany({
      where: {
        tenantId: principal.tenantId,
        clientId: principal.clientId,
        projectId,
        visibility: "CLIENT_VISIBLE",
        portalEnabled: true,
        status: "PUBLISHED",
        project: { archivedAt: null },
      },
      select: {
        id: true,
        title: true,
        periodStart: true,
        periodEnd: true,
        groupBy: true,
        includeAmounts: true,
        totalSeconds: true,
        billableSeconds: true,
        billableAmount: true,
        currency: true,
        publishedAt: true,
        snapshot: true,
      },
      orderBy: [{ periodStart: "desc" }, { publishedAt: "desc" }],
      // One past the cut, so the page can say older ones exist rather
      // than let a statement of record fall off the end silently.
      take: PORTAL_REPORT_LIMIT + 1,
    });
    const reportsTruncated = reportRows.length > PORTAL_REPORT_LIMIT;
    const reports: PortalTimeReport[] = [];
    for (const r of reportRows.slice(0, PORTAL_REPORT_LIMIT)) {
      // Non-null on every PUBLISHED row; the guard keeps the type honest.
      if (r.publishedAt === null) continue;
      reports.push({
        id: r.id,
        title: r.title,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        groupBy: r.groupBy,
        totalSeconds: r.totalSeconds,
        billableSeconds: r.billableSeconds,
        billableAmount: r.includeAmounts && r.billableAmount !== null ? money(Number(r.billableAmount.toString())) : null,
        currency: r.currency,
        publishedAt: r.publishedAt,
        snapshot: r.snapshot as ReportSnapshot,
      });
    }

    return { live, reports, reportsTruncated };
  });
}

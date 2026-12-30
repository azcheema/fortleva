import type { Metadata } from "next";
import { EyeOffIcon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { effectivePermissions } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { handleAuthzRedirect, mfaRedirectTarget } from "@/authz/redirects";
import { listClients } from "@/clients/service";
import { JumpLink } from "@/components/jump-link";
import { Callout, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { resolveTimeZone } from "@/i18n/resolve";
import { askedByUs } from "@/lib/asked-by-us";
import { localDateString } from "@/lib/duration";
import { requireTenantContext } from "@/members/tenant-context";
import { listBillRateCards, listCostRateCards, revealCostRates, type RateCardView } from "@/modules/time";
import { CURRENCIES, readPreferences } from "@/preferences/service";
import { listProjects } from "@/projects/service";
import { listServices } from "@/services/service";

import { CostLayerSwitch, CreateRateCardForm, RateCardTable, type RateCardRow, type ScopeOptions } from "./rate-cards";
import { daysOf, type RateDays } from "./rate-for";
import { rateRows } from "./rate-rows";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("rates") };
}

const PATH = "/settings/rates";

/**
 * /settings/rates (PLAN.md 2T screens; UI.md §3.1, rule 12, rule 14):
 * BILL cards — by workspace, member, project, member-on-project or
 * agreement — for rate:view_bill, managed with rate:manage_bill; what a
 * new one takes over from, on the form and in its answer; Reprice as
 * the audited correction (time:reprice). COST cards are the ✦ half:
 * listed (metadata) only behind a fresh factor, amounts revealed only
 * with `?cost=1` through the audited revealCostRates (never for somebody
 * else's page: `askedByUs`), and the tenant's cost layer switch
 * (settings:edit) lives beside them.
 */
export default async function RatesPage({ searchParams }: { searchParams: Promise<{ cost?: string }> }) {
  const { membership, actor } = await requireTenantContext();
  const ctx = { tenantId: membership.tenantId, actor };
  const t = await getTranslations("settings.rates");
  const tCommon = await getTranslations("common");
  const timezone = await resolveTimeZone();
  const sp = await searchParams;
  // Sent here by somebody else's page: the ask goes out of the address too, or our next redraw would show them.
  if (sp.cost === "1" && !askedByUs(await headers())) redirect(PATH);

  let bill: RateCardView[] | null = null;
  try {
    bill = await listBillRateCards(ctx);
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
  }
  if (!bill) {
    return (
      <Page width="form">
        <PageHeader title={t("title")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState variant="forbidden" title={tCommon("forbiddenTitle")} body={t("noPermission")} />
          </SectionCard>
        </div>
      </Page>
    );
  }

  // The label sources are other modules' view codes; a rate viewer who
  // lacks one simply gets ids labelled "outside your scope", not a 500.
  const orEmpty = <T,>(p: Promise<T[]>): Promise<T[]> =>
    p.catch((e: unknown) => {
      if (e instanceof AuthzError) return [];
      throw e;
    });
  const [{ held, prefs, members }, projectGroups, services, clients] = await Promise.all([
    withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => {
      // In SEQUENCE on the transaction's one connection — never a
      // `Promise.all` (AGENTS.md's standing trap; a permission resolution
      // is never a leg). Found by the slice-82 narrow review.
      const held = await effectivePermissions(tx, actor.memberId);
      const prefs = await readPreferences(tx, membership.tenantId);
      const members = await tx.member.findMany({
        select: { id: true, status: true, user: { select: { name: true } } },
        orderBy: { joinedAt: "asc" },
      });
      return { held, prefs, members };
    }),
    orEmpty(listProjects(ctx, { includeArchived: true })),
    orEmpty(listServices(ctx)),
    orEmpty(listClients(ctx, { includeArchived: true })),
  ]);

  const canManageBill = held.has("rate:manage_bill");
  const canViewCost = held.has("rate:view_cost");
  const canManageCost = held.has("rate:manage_cost");
  const canReprice = held.has("time:reprice");
  const canEditSettings = held.has("settings:edit");
  const today = localDateString(new Date(), timezone);

  // Labels, resolved here so the client table never formats anything.
  const memberName = new Map(members.map((m) => [m.id, m.user.name]));
  const projects = projectGroups.flatMap((g) => g.projects);
  const projectLabel = new Map(projects.map((p) => [p.id, `${p.key} · ${p.name}`]));
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const serviceLabel = new Map(
    services.map((s) => [s.id, `${s.name} · ${s.projectKey ?? clientName.get(s.clientId) ?? ""}`.replace(/ · $/, "")]),
  );
  const appliesTo = (c: RateCardView): string => {
    switch (c.scope) {
      case "TENANT":
        return t("workspaceDefault");
      case "MEMBER":
        return memberName.get(c.memberId ?? "") ?? t("unknownMember");
      case "PROJECT":
        return projectLabel.get(c.projectId ?? "") ?? t("unknownProject");
      case "PROJECT_MEMBER":
        return `${memberName.get(c.memberId ?? "") ?? t("unknownMember")} · ${projectLabel.get(c.projectId ?? "") ?? t("unknownProject")}`;
      case "SERVICE":
        return serviceLabel.get(c.serviceId ?? "") ?? t("unknownService");
    }
  };
  const billRows = await rateRows(bill, today, appliesTo);

  // ── the ✦ half ──────────────────────────────────────────────────────
  // Listing COST cards is itself ✦ (a fresh factor): a stale or missing
  // one is offered as a step-up link, never forced on page load. Only
  // the explicit `?cost=1` reveal redirects (then comes straight back).
  let costRows: RateCardRow[] | null = null;
  let costDays: RateDays[] = [];
  let costMfaHref: string | null = null;
  let costNeedsApp = false;
  let costRevealed = false;
  if (canViewCost) {
    try {
      const cost = await listCostRateCards(ctx);
      let amounts: Record<string, string> = {};
      if (sp.cost === "1" && cost.length > 0) {
        try {
          amounts = await revealCostRates(ctx, cost.slice(0, 50).map((c) => c.id));
          costRevealed = true;
        } catch (e) {
          handleAuthzRedirect(e, `${PATH}?cost=1`);
          if (!(e instanceof AuthzError)) throw e;
        }
      }
      costRows = await rateRows(cost, today, appliesTo, (c) => amounts[c.id] ?? null);
      costDays = daysOf(cost);
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
      costMfaHref = mfaRedirectTarget(e, PATH);
      costNeedsApp = e.mfaRemedy === "enrol";
    }
  }

  const options: ScopeOptions = {
    members: members.filter((m) => m.status === "ACTIVE").map((m) => ({ id: m.id, name: m.user.name })),
    projects: projects
      .filter((p) => p.status !== "ARCHIVED")
      .map((p) => ({ id: p.id, label: projectLabel.get(p.id)!, currency: p.billingCurrency })),
    services: services.filter((s) => s.status !== "ENDED").map((s) => ({ id: s.id, label: serviceLabel.get(s.id)! })),
  };

  return (
    <Page width="form">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          canManageBill ? (
            <Button asChild size="sm">
              <JumpLink to="new-rate">
                <PlusIcon />
                {t("bill.add")}
              </JumpLink>
            </Button>
          ) : null
        }
      />

      <div className="mt-6 flex flex-col gap-4">
        <SectionCard title={t("bill.title")} description={t("bill.description")} contentClassName="p-0">
          <RateCardTable
            rows={billRows}
            canClose={canManageBill}
            canReprice={canReprice}
            today={today}
            returnTo={PATH}
            scrollLabel={t("bill.title")}
            emptyTitle={t("bill.empty")}
            emptyBody={t("bill.emptyBody")}
            add={canManageBill ? { to: "new-rate", label: t("bill.add") } : undefined}
          />
        </SectionCard>

        {canManageBill ? (
          <SectionCard id="new-rate" title={t("form.title")}>
            <CreateRateCardForm
              kind="BILL"
              rates={daysOf(bill)}
              options={options}
              currencies={CURRENCIES}
              defaultCurrency={prefs.currencyDefault}
              today={today}
              returnTo={PATH}
              canReprice={canReprice}
            />
          </SectionCard>
        ) : null}

        {canViewCost ? (
          <SectionCard
            title={
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true">{"✦"}</span>
                {t("cost.title")}
              </span>
            }
            description={<span id="cost-layer-hint">{t("cost.description")}</span>}
            actions={<CostLayerSwitch enabled={prefs.finance.costRatesEnabled} canEdit={canEditSettings} />}
            contentClassName="p-0"
          >
            {costRows === null ? (
              <div className="p-4">
                <Callout tone="info" role="status">
                  <span className="flex flex-wrap items-center justify-between gap-3">
                    <span>{t(costNeedsApp ? "cost.appRequired" : "cost.mfaRequired")}</span>
                    {costMfaHref ? (
                      <Button asChild size="sm" variant="outline" data-testid="cost-mfa-link">
                        <Link href={costMfaHref}>
                          <ShieldCheckIcon aria-hidden="true" />
                          {t(costNeedsApp ? "cost.setUpApp" : "cost.confirm")}
                        </Link>
                      </Button>
                    ) : null}
                  </span>
                </Callout>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
                  <p className="text-xs text-muted-foreground">{t("cost.layerHint")}</p>
                  {costRows.length > 0 ? (
                    costRevealed ? (
                      <Button asChild variant="outline" size="sm" data-testid="cost-hide">
                        <Link href={PATH}>
                          <EyeOffIcon aria-hidden="true" />
                          {t("cost.hide")}
                        </Link>
                      </Button>
                    ) : (
                      <Button asChild size="sm" data-testid="cost-reveal">
                        <Link href={`${PATH}?cost=1`}>
                          <span aria-hidden="true">{"✦"}</span>
                          {t("cost.reveal")}
                        </Link>
                      </Button>
                    )
                  ) : null}
                </div>
                {costRevealed ? (
                  <div className="px-4 pt-3">
                    <Callout tone="info" role="status">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheckIcon aria-hidden="true" className="size-4" />
                        {t("cost.revealed")}
                      </span>
                    </Callout>
                  </div>
                ) : null}
                <RateCardTable
                  rows={costRows}
                  canClose={canManageCost}
                  canReprice={canManageCost && canReprice}
                  today={today}
                  returnTo={PATH}
                  scrollLabel={t("cost.title")}
                  emptyTitle={t("cost.empty")}
                  emptyBody={t("cost.emptyBody")}
                  add={canManageCost ? { to: "new-cost-rate", label: t("cost.add") } : undefined}
                />
                {canManageCost ? (
                  <div id="new-cost-rate" className="scroll-mt-16 border-t border-border p-4">
                    <h3 className="mb-3 text-sm font-semibold">{t("form.costTitle")}</h3>
                    <CreateRateCardForm
                      kind="COST"
                      rates={costDays}
                      options={options}
                      currencies={CURRENCIES}
                      defaultCurrency={prefs.currencyDefault}
                      today={today}
                      returnTo={PATH}
                      canReprice={canReprice}
                    />
                  </div>
                ) : null}
              </>
            )}
          </SectionCard>
        ) : null}
      </div>
    </Page>
  );
}

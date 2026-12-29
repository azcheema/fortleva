import { PlusIcon, ReceiptIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";

import { AuthzError } from "@/authz/errors";
import { JumpLink } from "@/components/jump-link";
import { Disclosure, EmptyState, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { accessibleCodes, moduleOpenForMember } from "@/entitlements/resolver";
import { resolveTimeZone } from "@/i18n/resolve";
import { localDateString } from "@/lib/duration";
import { formatDurationSeconds } from "@/lib/format";
import { addDays, monthContaining } from "@/lib/week";
import { requireTenantContext } from "@/members/tenant-context";
import { nextInvoiced } from "@/modules/invoicing";
import { agreementConsumption, listBillRateCards, type RateCardView } from "@/modules/time";
import { CURRENCIES, readPreferences } from "@/preferences/service";
import { anchorOf } from "@/services/renewal-dates";
import { listServices, type ServiceRow } from "@/services/service";

import { CreateRateCardForm, RateCardTable } from "@/app/(tenant)/(authed)/settings/rates/rate-cards";
import { daysOf } from "@/app/(tenant)/(authed)/settings/rates/rate-for";
import { rateRows, rateText } from "@/app/(tenant)/(authed)/settings/rates/rate-rows";

import { loadClient } from "../data";

import { AgreementRow } from "./agreement-row";
import { utcDayOf, type AgreementItem } from "./agreement-shape";
import { NewAgreement } from "./new-agreement";

/** The tab's rate verbs — `time`-module codes, none of them ✦. */
const AGREEMENT_CODES = ["rate:view_bill", "rate:manage_bill", "time:reprice"] as const;

/** The renewal day an agreement's next invoice is for, or would be if it had a price, by the renewal job's own rule. */
function nextInvoicedOf(s: ServiceRow, today: string): string | null {
  const renewsOn = utcDayOf(s.renewsAt);
  const anchorDay = renewsOn === null ? null : anchorOf(renewsOn, s.renewalDay);
  if (renewsOn === null || anchorDay === null || s.billingInterval === null) return null;
  // A paused one as "Run again" leaves it (`setAgreementRunning`): from the first renewal from today on.
  const paused = s.status === "PAUSED";
  const through = utcDayOf(s.invoicedThrough);
  return nextInvoiced({
    renewsOn,
    interval: s.billingInterval,
    anchorDay,
    endsOn: utcDayOf(s.endsAt),
    invoicedThrough: paused && through !== null && through < addDays(today, -1) ? null : through,
    invoiceFrom: paused ? null : utcDayOf(s.invoiceFrom),
    today,
    // The day alone is asked for, and it is the same for every price there can be.
    price: 1n,
  });
}

/**
 * Agreements tab (UI.md §3.1, 2T D4): the client's Service rows
 * presented as agreements — what the client buys — each with its open
 * BILL rate (rate:view_bill; the column does not exist without it, rule
 * 14) and this month's consumption, plus the SERVICE-scoped rate cards
 * and an add-a-rate form pinned to this client's agreements
 * (rate:manage_bill). Creating and ending agreements is service:*, as
 * on the old Overview card.
 *
 * Since slice 158 it says "agreement" and never "service", tells it from a
 * contract in its first line, and keeps both forms folded once there is
 * something above them to read.
 */
export default async function ClientAgreementsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await loadClient(id);
  if (!client.caps.viewServices) notFound();
  const { membership, actor } = await requireTenantContext();
  const ctx = { tenantId: membership.tenantId, actor };
  const t = await getTranslations("clients");
  const tRates = await getTranslations("settings.rates");
  const locale = await getLocale();
  const format = await getFormatter();
  const timezone = await resolveTimeZone();
  const returnTo = `/clients/${client.id}/agreements`;

  const [services, { open, prefs, invoicing }] = await Promise.all([
    listServices(ctx, { clientId: client.id }),
    withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => {
      // IN SEQUENCE on this one transaction (AGENTS.md: a `Promise.all`
      // leg on one interactive transaction can resolve `undefined`). And
      // all four gates, not the bare permission: the three are `time`-
      // module codes, so with time switched off the rate column, "Add a
      // rate", Close and Reprice were drawn over services that refused.
      const open = await accessibleCodes(tx, membership.tenantId, actor, AGREEMENT_CODES);
      const prefs = await readPreferences(tx, membership.tenantId);
      // Without it nothing is drafted for a renewal, and the page says nothing of invoices.
      const invoicing = await moduleOpenForMember(tx, membership.tenantId, "invoicing");
      return { open, prefs, invoicing };
    }),
  ]);
  const canViewBill = open.has("rate:view_bill");
  const canManageBill = open.has("rate:manage_bill");
  const canReprice = open.has("time:reprice");
  const canAddService = client.caps.createServices && client.status === "ACTIVE";
  const today = localDateString(new Date(), timezone);
  const month = monthContaining(today);

  // This month's hours per agreement (a SUM, never a ledger) — scoped by the service.
  const usage: Record<string, string> = {};
  await Promise.all(
    services.map(async (s) => {
      try {
        const c = await agreementConsumption(ctx, s.id, month);
        if (c.seconds > 0) usage[s.id] = formatDurationSeconds(locale, c.seconds, prefs.durationStyle);
      } catch (e) {
        if (!(e instanceof AuthzError)) throw e;
      }
    }),
  );

  // The SERVICE-scoped cards of this client's agreements (rate:view_bill).
  let cards: RateCardView[] = [];
  if (canViewBill && services.length > 0) {
    const ids = new Set(services.map((s) => s.id));
    try {
      cards = (await listBillRateCards(ctx, { scope: "SERVICE" })).filter((c) => c.serviceId && ids.has(c.serviceId));
    } catch (e) {
      if (!(e instanceof AuthzError)) throw e;
    }
  }
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const rows = await rateRows(cards, today, (c) => serviceName.get(c.serviceId ?? "") ?? tRates("unknownService"));
  // The rate: the SERVICE card that applies today, one per agreement (the EXCLUDE guarantees at most one).
  const rateOf = (serviceId: string): string | null => {
    const current = cards.find(
      (c) => c.serviceId === serviceId && c.effectiveFrom <= today && (c.effectiveTo === null || c.effectiveTo > today),
    );
    return current?.amount ? rateText(locale, tRates("perHour"), current.amount, current.currency) : null;
  };
  const day = (d: Date | null) => (d ? format.dateTime(d, { dateStyle: "medium", timeZone: "UTC" }) : null);
  // The job goes by the workspace's calendar, whatever the reader's.
  const jobDay = localDateString(new Date(), prefs.timezone);
  const items: AgreementItem[] = services.map((s) => {
    const amount = s.priceExVat === null ? Number.NaN : Number(s.priceExVat);
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      billingInterval: s.billingInterval,
      status: s.status,
      project: s.projectKey ? { key: s.projectKey } : null,
      price: s.priceExVat,
      // The AMOUNT only ("7 500,00"): the row draws the currency beside it —
      // its select when editable, text when not — never twice.
      priceLabel:
        s.priceExVat === null
          ? null
          : Number.isFinite(amount)
            ? format.number(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : s.priceExVat,
      currency: s.currency,
      renewsOn: utcDayOf(s.renewsAt),
      renewsLabel: day(s.renewsAt),
      endsOn: utcDayOf(s.endsAt),
      endsLabel: day(s.endsAt),
      ...(canViewBill ? { rate: rateOf(s.id) } : {}),
      thisMonth: usage[s.id] ?? null,
      invoiceRenewals: s.invoiceRenewals,
      invoicedThrough: utcDayOf(s.invoicedThrough),
      invoicedThroughLabel: day(s.invoicedThrough),
      invoicedAhead: invoicing && s.invoicedThrough !== null && utcDayOf(s.invoicedThrough)! > jobDay,
      nextInvoiced: nextInvoicedOf(s, jobDay),
    };
  });

  return (
    <div className="flex flex-col gap-6">
      <SectionCard title={t("agreements.title")} description={t("agreements.description")} contentClassName="p-0">
        {services.length === 0 ? (
          <div className="px-4">
            {canAddService ? (
              <EmptyState
                variant="empty"
                icon={ReceiptIcon}
                title={t("services.empty")}
                body={[t("services.emptyDescription"), ...(invoicing ? [t("services.emptyInvoices")] : [])].join(" ")}
                action={
                  <Button asChild size="sm">
                    <JumpLink to="new-service">
                      <PlusIcon />
                      {t("services.add")}
                    </JumpLink>
                  </Button>
                }
              />
            ) : (
              <EmptyState
                variant="forbidden"
                icon={ReceiptIcon}
                title={t("services.emptyReadOnly")}
                body={t("services.emptyReadOnlyDescription")}
              />
            )}
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((item) => (
              <AgreementRow
                key={item.id}
                clientId={client.id}
                item={item}
                can={{ edit: client.caps.editServices, delete: client.caps.deleteServices }}
                invoiced={invoicing && client.status === "ACTIVE"}
                currencies={CURRENCIES}
                defaultCurrency={prefs.currencyDefault}
              />
            ))}
          </ul>
        )}
        {canAddService ? (
          <div id="new-service" className="scroll-mt-16 border-t border-border p-4">
            <NewAgreement
              clientId={client.id}
              projects={client.projects.map((p) => ({ id: p.id, key: p.key, name: p.name }))}
              currencies={CURRENCIES}
              defaultCurrency={prefs.currencyDefault}
              first={services.length === 0}
              invoicing={invoicing}
            />
          </div>
        ) : null}
      </SectionCard>

      {canViewBill && services.length > 0 ? (
        <SectionCard title={t("agreements.rates.title")} description={t("agreements.rates.description")} contentClassName="p-0">
          {/* Most agreements never have one: a sentence and a closed fold until they do. */}
          {rows.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t("agreements.rates.empty")}</p>
          ) : (
            <RateCardTable
              rows={rows}
              canClose={canManageBill}
              canReprice={canReprice}
              today={today}
              returnTo={returnTo}
              scrollLabel={t("agreements.rates.title")}
              emptyTitle={t("agreements.rates.empty")}
              emptyBody={t("agreements.rates.description")}
            />
          )}
          {canManageBill ? (
            <div className="border-t border-border p-4">
              <Disclosure label={t("agreements.rates.add")} className="-ml-2.5" contentClassName="ml-2.5">
                <CreateRateCardForm
                  kind="BILL"
                  rates={daysOf(cards)}
                  fixedScope="SERVICE"
                  options={{
                    members: [],
                    projects: [],
                    services: services.filter((s) => s.status !== "ENDED").map((s) => ({ id: s.id, label: s.name })),
                  }}
                  currencies={CURRENCIES}
                  defaultCurrency={services.find((s) => s.currency)?.currency ?? prefs.currencyDefault}
                  today={today}
                  returnTo={returnTo}
                  canReprice={canReprice}
                />
              </Disclosure>
            </div>
          ) : null}
        </SectionCard>
      ) : null}
    </div>
  );
}

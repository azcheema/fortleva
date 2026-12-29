import type { Metadata } from "next";
import { BookOpenCheckIcon, ClockIcon, PlusIcon, ReceiptTextIcon } from "lucide-react";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";

import { resolveScope } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { JumpLink } from "@/components/jump-link";
import { Callout, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { TabNav } from "@/components/tab-nav";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { hasAccess } from "@/entitlements/resolver";
import { requireTenantContext } from "@/members/tenant-context";
import {
  INVOICE_LIST_LIMIT,
  INVOICE_SHOWS,
  isInvoiceShow,
  listInvoiceableClients,
  listInvoices,
  listReadyToInvoice,
  readYearEndReminder,
  type InvoiceList,
  type InvoiceShow,
} from "@/modules/invoicing";

import { NeedsClient } from "../clients/needs-client";
import { InvoiceFilter } from "./invoice-filter";
import { InvoiceOwed } from "./invoice-owed";
import { InvoiceTable } from "./invoice-table";
import { NewInvoice, type InvoiceableClient } from "./new-invoice";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("invoices.list");
  return { title: t("title") };
}

/**
 * /invoices (Phase 4 slice 107; founder decision C75 (f), step 1) — every
 * invoice the member's client scope reaches, newest first; a draft wears
 * "Draft" where the number will be and its total is computed from its lines.
 * Since slice 154 (C119) the list says WHERE EACH STANDS, and its tabs
 * (`?show=`) which wait to be sent, wait for their money or are overdue; what
 * is still to come in stands under its title. `?client=` narrows all of it to
 * one client. The list comes first since slice 158, as on every page that has
 * one: "New invoice" (for `invoice:create`) stands under it and the header
 * leads there — a client, optionally one of its projects, and "Create draft" —
 * and the hours that wait to be invoiced have a page of their own, which the
 * header leads to with the number of clients they are for. `invoice:view` on
 * all four gates — the invoicing module closes it.
 */
export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ client?: string | string[]; show?: string | string[] }>;
}) {
  const { membership, actor } = await requireTenantContext();
  const ctx = { tenantId: membership.tenantId, actor };
  const t = await getTranslations("invoices.list");
  const tCommon = await getTranslations("common");
  const format = await getFormatter();
  const locale = await getLocale();
  const { client, show } = await searchParams;
  const clientFilter = typeof client === "string" ? client : "";
  const shown = isInvoiceShow(show) ? show : null;

  let listed: InvoiceList | null = null;
  try {
    listed = await listInvoices(ctx, { clientId: clientFilter || null, show: shown });
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
  }
  if (!listed) {
    return (
      <Page>
        <PageHeader title={t("title")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState variant="forbidden" title={tCommon("forbiddenTitle")} body={t("noPermission")} />
          </SectionCard>
        </div>
      </Page>
    );
  }

  const canCreate = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
    hasAccess(tx, membership.tenantId, actor, "invoice:create"),
  );
  const clients: readonly InvoiceableClient[] = canCreate ? await listInvoiceableClients(ctx) : [];
  const { canGenerate, canExport } = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => ({
    canGenerate: await hasAccess(tx, membership.tenantId, actor, "invoice:generate_from_time"),
    // Slice 111 (C82): the bookkeeping file — its page also wants every client.
    canExport: (await hasAccess(tx, membership.tenantId, actor, "invoice:export")) && (await resolveScope(tx, actor)).all,
  }));
  // Slice 110 (C80 (a)): how many clients have hours that are on no invoice yet, for a
  // member who may put them on one. They have a page of their own (`ready/`).
  const ready = canGenerate ? await listReadyToInvoice(ctx) : null;
  // Slice 111b (C83 (a)): the cash method's year end, while it waits to be
  // booked — for whoever the Bookkeeping link is shown to.
  const yearEndDue = canExport ? await readYearEndReminder(ctx) : null;
  const tReady = await getTranslations("invoices.ready");
  const tBookkeeping = await getTranslations("invoices.bookkeeping");

  // The filter offers the clients the member can see invoices of, those they
  // could make one for, and the one in the URL: the same ones under every tab.
  const names = new Map<string, string>();
  for (const c of clients) names.set(c.id, c.name);
  for (const c of listed.clients) names.set(c.id, c.name);
  const filterOptions = [
    { value: "", label: t("allClients") },
    ...[...names.entries()]
      .sort(([, a], [, b]) => a.localeCompare(b, locale))
      .map(([value, label]) => ({ value, label })),
  ];
  const rows = listed.rows;
  const { counts, owed } = listed;
  // An invoice needs a client: until there is one, a single box says so and leads to it (slice 150). Beside
  // older invoices, or while the list is narrowed, the form's own card says it instead.
  const nobodyToInvoice =
    canCreate && clients.length === 0 && !clientFilter && shown === null && rows.length === 0 && (ready?.length ?? 0) === 0;
  // Each tab keeps the client, as the client's select keeps the tab. None over a list with nothing to divide.
  const hrefOf = (tab: InvoiceShow | null): string => {
    const query = new URLSearchParams();
    if (clientFilter) query.set("client", clientFilter);
    if (tab !== null) query.set("show", tab);
    return query.size === 0 ? "/invoices" : `/invoices?${query}`;
  };
  const tabs =
    rows.length === 0 && shown === null
      ? null
      : [
          { href: hrefOf(null), label: t("tabs.all"), active: shown === null },
          ...INVOICE_SHOWS.map((tab) => ({
            href: hrefOf(tab),
            label: t(`tabs.${tab}`),
            active: shown === tab,
            count: tab === "paid" ? undefined : counts[tab],
          })),
        ];

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            {ready && !nobodyToInvoice ? (
              <Button asChild size="sm" variant="outline">
                <Link href="/invoices/ready" data-testid="open-ready">
                  <ClockIcon aria-hidden />
                  {tReady("title")}
                  {ready.length > 0 ? <span className="num font-normal text-muted-foreground">{ready.length}</span> : null}
                </Link>
              </Button>
            ) : null}
            {canExport ? (
              <Button asChild size="sm" variant="outline">
                <Link href="/invoices/bookkeeping" data-testid="open-bookkeeping">
                  <BookOpenCheckIcon aria-hidden />
                  {tBookkeeping("open")}
                </Link>
              </Button>
            ) : null}
            {canCreate && clients.length > 0 ? (
              <Button asChild size="sm">
                <JumpLink to="new-invoice">
                  <PlusIcon aria-hidden />
                  {t("newTitle")}
                </JumpLink>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mt-6 flex flex-col gap-4">
        {yearEndDue ? (
          <div data-testid="year-end-reminder">
            <Callout
              tone="caution"
              title={tBookkeeping("yearEnd.reminder.title", {
                day: format.dateTime(new Date(`${yearEndDue}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }),
              })}
            >
              {tBookkeeping("yearEnd.reminder.body")}{" "}
              <Link
                href="/invoices/bookkeeping#year-end"
                className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {tBookkeeping("yearEnd.reminder.action")}
              </Link>
            </Callout>
          </div>
        ) : null}
        <SectionCard
          title={t("listTitle")}
          description={rows.length > 0 || shown !== null ? <InvoiceOwed owed={owed} none={t("nothingOwed")} /> : undefined}
          actions={
            filterOptions.length > 2 ? (
              <InvoiceFilter value={names.has(clientFilter) ? clientFilter : ""} show={shown} options={filterOptions} />
            ) : null
          }
          contentClassName={tabs === null ? undefined : "p-0"}
        >
          {tabs ? <TabNav tabs={tabs} className="px-2" scroll={false} /> : null}
          {rows.length > 0 ? (
            <InvoiceTable rows={rows} showClient label={t("listTitle")} />
          ) : shown !== null ? (
            <EmptyState variant="filtered" icon={ReceiptTextIcon} title={t(`nothingIn.${shown}`)} />
          ) : canCreate && clients.length > 0 ? (
            <EmptyState
              variant="empty"
              icon={ReceiptTextIcon}
              title={clientFilter ? t("emptyForClient") : t("empty")}
              body={t("emptyBody")}
              action={
                <Button asChild variant="outline">
                  <JumpLink to="new-invoice">{t("emptyAction")}</JumpLink>
                </Button>
              }
            />
          ) : nobodyToInvoice ? (
            <NeedsClient ctx={ctx} why="invoice" />
          ) : (
            <EmptyState variant="filtered" icon={ReceiptTextIcon} title={clientFilter ? t("emptyForClient") : t("empty")} />
          )}
        </SectionCard>
        {listed.more ? (
          <p className="text-xs text-muted-foreground" data-testid="invoice-list-limited">
            {t(clientFilter ? "limitedForClient" : "limited", { limit: INVOICE_LIST_LIMIT })}
          </p>
        ) : null}
        {canCreate && !nobodyToInvoice ? (
          <SectionCard id="new-invoice" title={t("newTitle")}>
            {clients.length > 0 ? (
              <NewInvoice clients={clients} initialClientId={clientFilter} />
            ) : (
              <NeedsClient ctx={ctx} why="invoice" />
            )}
          </SectionCard>
        ) : null}
      </div>
    </Page>
  );
}

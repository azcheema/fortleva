import type { Metadata } from "next";
import { BookOpenCheckIcon, ReceiptTextIcon } from "lucide-react";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";

import { resolveScope } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { Callout, DataTable, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { TabNav } from "@/components/tab-nav";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { hasAccess } from "@/entitlements/resolver";
import { formatDurationSeconds, formatMoney } from "@/lib/format";
import { requireTenantContext } from "@/members/tenant-context";
import {
  INVOICE_LIST_LIMIT,
  INVOICE_SHOWS,
  isInvoiceShow,
  listInvoiceableClients,
  listInvoices,
  listReadyToInvoice,
  minorToNumber,
  readYearEndReminder,
  type InvoiceList,
  type InvoiceShow,
} from "@/modules/invoicing";
import { readPreferences } from "@/preferences/service";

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
 * one client. "New invoice" (for `invoice:create`) is an inline row: a client,
 * optionally one of its projects, and "Create draft". `invoice:view` on all
 * four gates — the invoicing module closes it.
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
  // Slice 110 (C80 (a)): the clients with billable hours waiting — for a
  // member who may put hours on invoices; every value through the database's
  // twin of the rounding (`listReadyToInvoice`).
  const { canGenerate, canExport, prefs } = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => ({
    canGenerate: await hasAccess(tx, membership.tenantId, actor, "invoice:generate_from_time"),
    // Slice 111 (C82): the bookkeeping file — its page also wants every client.
    canExport: (await hasAccess(tx, membership.tenantId, actor, "invoice:export")) && (await resolveScope(tx, actor)).all,
    prefs: await readPreferences(tx, membership.tenantId),
  }));
  const ready = canGenerate ? await listReadyToInvoice(ctx) : null;
  // Slice 111b (C83 (a)): the cash method's year end, while it waits to be
  // booked — for whoever the Bookkeeping link is shown to.
  const yearEndDue = canExport ? await readYearEndReminder(ctx) : null;
  const tReady = await getTranslations("invoices.ready");
  const tBookkeeping = await getTranslations("invoices.bookkeeping");
  const hours = (seconds: number) => formatDurationSeconds(locale, seconds, prefs.durationStyle);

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
          canExport ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/invoices/bookkeeping" data-testid="open-bookkeeping">
                <BookOpenCheckIcon aria-hidden />
                {tBookkeeping("open")}
              </Link>
            </Button>
          ) : null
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
        {canCreate && !nobodyToInvoice ? (
          <SectionCard id="new-invoice" title={t("newTitle")}>
            {clients.length > 0 ? (
              <NewInvoice clients={clients} initialClientId={clientFilter} />
            ) : (
              <NeedsClient ctx={ctx} why="invoice" />
            )}
          </SectionCard>
        ) : null}
        {ready && !nobodyToInvoice ? (
          <SectionCard
            id="ready-to-invoice"
            title={tReady("title")}
            description={tReady("description")}
            contentClassName={ready.length === 0 ? undefined : "p-0"}
          >
            {ready.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="ready-empty">
                {tReady("empty")}
              </p>
            ) : (
              <DataTable flush scrollLabel={tReady("title")}>
                <Table data-testid="ready-list">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{tReady("columns.client")}</TableHead>
                      <TableHead className="w-[10ch] text-right">{tReady("columns.hours")}</TableHead>
                      <TableHead className="text-right">{tReady("columns.value")}</TableHead>
                      <TableHead priority="low">{tReady("columns.oldest")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ready.map((r) => {
                      const seconds = r.byCurrency.reduce((s, c) => s + c.seconds, 0) + r.noRateSeconds;
                      return (
                        <TableRow key={r.clientId} data-testid="ready-row" data-client-id={r.clientId}>
                          {/* The client YIELDS (`contain-inline-size`): a long name never widens the card. */}
                          <TableCell className="min-w-24">
                            <div className="flex w-full min-w-0 items-baseline gap-2 contain-inline-size">
                              <Link
                                href={`/invoices/ready/${r.clientId}`}
                                title={r.name}
                                className="min-w-0 truncate rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                              >
                                {r.name}
                              </Link>
                              {r.archived ? <span className="shrink-0 text-2xs text-muted-foreground">{tReady("archived")}</span> : null}
                            </div>
                          </TableCell>
                          <TableCell className="num text-right whitespace-nowrap">{hours(seconds)}</TableCell>
                          {/* `leading-4`: the "without a rate" line under the value
                              keeps the row's 36px pitch (the credit note label's rule). */}
                          <TableCell className="num text-right whitespace-nowrap leading-4" data-testid="ready-value">
                            {r.byCurrency.map((c) => formatMoney(locale, minorToNumber(c.amount), c.currency)).join(" · ")}
                            {r.noRateSeconds > 0 ? (
                              <span className="block text-2xs text-muted-foreground">{tReady("noRate", { hours: hours(r.noRateSeconds) })}</span>
                            ) : null}
                          </TableCell>
                          <TableCell priority="low" className="num whitespace-nowrap text-muted-foreground">
                            {format.dateTime(new Date(`${r.oldest}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </DataTable>
            )}
          </SectionCard>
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
                  <a href="#new-invoice">{t("emptyAction")}</a>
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
      </div>
    </Page>
  );
}

import { ArrowLeftIcon, ClockIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";

import { AuthzError } from "@/authz/errors";
import { DataTable, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { formatDurationSeconds, formatMoney } from "@/lib/format";
import { requireTenantContext } from "@/members/tenant-context";
import { listReadyToInvoice, minorToNumber, type ReadyClient } from "@/modules/invoicing";
import { readPreferences } from "@/preferences/service";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("invoices.ready");
  return { title: t("title") };
}

/**
 * /invoices/ready — the clients whose hours are on no invoice yet, the most valuable
 * first (Phase 4 slice 110; founder decision C80 (a)). A page of its own since slice
 * 158: it stood above the invoices, where somebody looking for an invoice met a second
 * list first, and a workspace that charges by the hour always has one.
 *
 * `invoice:view` + `invoice:generate_from_time` on all four gates, over the clients in
 * the member's DIRECT scope (`listReadyToInvoice`); every value through the database's
 * twin of the rounding.
 */
export default async function HoursToInvoicePage() {
  const { membership, actor } = await requireTenantContext();
  const [t, tList, tHours, tCommon, format, locale] = await Promise.all([
    getTranslations("invoices.ready"),
    getTranslations("invoices.list"),
    getTranslations("invoices.hours"),
    getTranslations("common"),
    getFormatter(),
    getLocale(),
  ]);

  let clients: readonly ReadyClient[] | null = null;
  try {
    clients = await listReadyToInvoice({ tenantId: membership.tenantId, actor });
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
  }
  if (!clients) {
    return (
      <Page>
        <PageHeader title={t("title")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState variant="forbidden" title={tCommon("forbiddenTitle")} body={tHours("noPermission")} />
          </SectionCard>
        </div>
      </Page>
    );
  }

  const prefs = await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
    readPreferences(tx, membership.tenantId),
  );
  const hours = (seconds: number) => formatDurationSeconds(locale, seconds, prefs.durationStyle);

  return (
    <Page>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/invoices">
              <ArrowLeftIcon aria-hidden />
              {tList("title")}
            </Link>
          </Button>
        }
      />
      <div className="mt-6">
        <SectionCard contentClassName={clients.length === 0 ? undefined : "p-0"}>
          {clients.length === 0 ? (
            <EmptyState variant="filtered" icon={ClockIcon} title={t("empty")} body={t("emptyBody")} />
          ) : (
            <DataTable flush scrollLabel={t("title")}>
              <Table data-testid="ready-list">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("columns.client")}</TableHead>
                    <TableHead className="w-[10ch] text-right">{t("columns.hours")}</TableHead>
                    <TableHead className="text-right">{t("columns.value")}</TableHead>
                    <TableHead priority="low">{t("columns.oldest")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {clients.map((client) => {
                    const seconds = client.byCurrency.reduce((sum, c) => sum + c.seconds, 0) + client.noRateSeconds;
                    return (
                      <TableRow key={client.clientId} data-testid="ready-row" data-client-id={client.clientId}>
                        {/* The client YIELDS (`contain-inline-size`): a long name never widens the card. */}
                        <TableCell className="min-w-24">
                          <div className="flex w-full min-w-0 items-baseline gap-2 contain-inline-size">
                            <Link
                              href={`/invoices/ready/${client.clientId}`}
                              title={client.name}
                              className="min-w-0 truncate rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            >
                              {client.name}
                            </Link>
                            {client.archived ? <span className="shrink-0 text-2xs text-muted-foreground">{t("archived")}</span> : null}
                          </div>
                        </TableCell>
                        <TableCell className="num text-right whitespace-nowrap">{hours(seconds)}</TableCell>
                        {/* `leading-4`: the "without a rate" line under the value
                            keeps the row's 36px pitch (the credit note label's rule). */}
                        <TableCell className="num text-right whitespace-nowrap leading-4" data-testid="ready-value">
                          {client.byCurrency.map((c) => formatMoney(locale, minorToNumber(c.amount), c.currency)).join(" · ")}
                          {client.noRateSeconds > 0 ? (
                            <span className="block text-2xs text-muted-foreground">
                              {t("noRate", { hours: hours(client.noRateSeconds) })}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell priority="low" className="num whitespace-nowrap text-muted-foreground">
                          {format.dateTime(new Date(`${client.oldest}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </DataTable>
          )}
        </SectionCard>
      </div>
    </Page>
  );
}

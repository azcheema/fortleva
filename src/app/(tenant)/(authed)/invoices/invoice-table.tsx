import Link from "next/link";
import { useFormatter, useLocale, useTranslations } from "next-intl";

import { DataTable } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HIDE_FROM } from "@/components/ui/table-rungs";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { minorToNumber, signed, type InvoiceListRow, type InvoiceStanding } from "@/modules/invoicing";

/** Something for the agency to do is `caution`; what the client has to do is under way. */
const TONE: Readonly<Record<InvoiceStanding, "neutral" | "brand" | "caution" | "success">> = {
  draft: "neutral",
  unsent: "caution",
  waiting: "brand",
  overdue: "caution",
  overdueUnsent: "caution",
  paid: "success",
  credited: "neutral",
  sent: "neutral",
};

/** Where an invoice stands (`invoiceStanding`), in the same words on the list, on a client's tab and on its own page. */
export function InvoiceStateBadge({ standing, ...props }: { standing: InvoiceStanding; "data-testid"?: string }) {
  const t = useTranslations("invoices.list.states");
  return (
    <Badge variant={TONE[standing]} {...props}>
      {t(standing)}
    </Badge>
  );
}

/**
 * The invoices table (slice 154) — `/invoices` (every client) and the client
 * page's Invoices tab (one client: `showClient` false). One table, so the two
 * lists cannot drift apart (UI.md §12).
 *
 * Its state stands in a column of its own. Where the table is too narrow for one it is
 * a small line under the client's name, which gives way to the other columns; under the
 * number, "Credit note" beside it made that column wider than a phone had room for. On a
 * client's own tab there is no name, and all the room there is under the number. Never
 * more than ONE small line in a cell (`leading-4`), or the row would be taller than its
 * neighbours. A draft's number already reads "Draft".
 */
export function InvoiceTable({ rows, showClient, label }: { rows: readonly InvoiceListRow[]; showClient: boolean; label: string }) {
  const t = useTranslations("invoices.list");
  const format = useFormatter();
  const locale = useLocale();
  /** A stored day (UTC midnight), formatted in UTC, or a zone west of it shows the day before. */
  const day = (d: Date): string => format.dateTime(d, { dateStyle: "medium", timeZone: "UTC" });
  return (
    <DataTable flush scrollLabel={label}>
      <Table data-testid="invoice-list">
        <TableHeader>
          <TableRow>
            <TableHead>{t("columns.number")}</TableHead>
            {showClient ? <TableHead className="w-full">{t("columns.client")}</TableHead> : null}
            <TableHead priority="medium">{t("columns.state")}</TableHead>
            <TableHead priority="medium">{t("columns.due")}</TableHead>
            <TableHead priority="low">{t("columns.date")}</TableHead>
            <TableHead priority="lower">{t("columns.project")}</TableHead>
            <TableHead className="text-right">{t("columns.total")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const made = r.kind === "CREDIT_NOTE" ? "credit" : r.origin === "RENEWAL" ? "renewal" : null;
            const late = r.standing === "overdue" || r.standing === "overdueUnsent";
            const small = "block text-2xs text-muted-foreground";
            /** The state, for where it has no column. */
            const state =
              r.standing === "draft" ? null : (
                <span className={cn(TONE[r.standing] === "caution" && "text-(--tone-caution-fg)", HIDE_FROM.medium)}>
                  {!showClient && made !== null ? " · " : null}
                  {t(`states.${r.standing}`)}
                </span>
              );
            const underNumber = showClient ? null : state;
            return (
              <TableRow key={r.id} data-testid="invoice-row" data-invoice-id={r.id} data-status={r.status} data-standing={r.standing}>
                <TableCell className="whitespace-nowrap leading-4">
                  <Link
                    href={`/invoices/${r.id}`}
                    className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {r.displayNumber ? <span className="num-id font-mono">{r.displayNumber}</span> : t("draftLink")}
                  </Link>
                  {made !== null || underNumber !== null ? (
                    <span className={cn(small, made === null && HIDE_FROM.medium)}>
                      {made !== null ? (
                        <span data-testid={`invoice-row-${made}`}>{made === "credit" ? t("creditNote") : t("renewal")}</span>
                      ) : null}
                      {underNumber}
                    </span>
                  ) : null}
                </TableCell>
                {showClient ? (
                  // The client YIELDS (`contain-inline-size`): a long name never widens the card.
                  <TableCell className="min-w-24 leading-4">
                    <div className="w-full min-w-0 contain-inline-size">
                      <span className="block truncate" title={r.client.name}>
                        {r.client.name}
                      </span>
                      {state !== null ? <span className={cn(small, "truncate", HIDE_FROM.medium)}>{state}</span> : null}
                    </div>
                  </TableCell>
                ) : null}
                <TableCell priority="medium">
                  <InvoiceStateBadge standing={r.standing} data-testid="invoice-row-state" />
                </TableCell>
                <TableCell priority="medium" className={cn("num whitespace-nowrap text-muted-foreground", late && "text-(--tone-caution-fg)")}>
                  {r.dueDate ? day(r.dueDate) : null}
                </TableCell>
                <TableCell priority="low" className="num whitespace-nowrap text-muted-foreground">
                  {r.issueDate ? day(r.issueDate) : format.dateTime(r.createdAt, { dateStyle: "medium" })}
                </TableCell>
                <TableCell priority="lower" className="max-w-40 truncate text-muted-foreground" title={r.project?.name}>
                  {r.project ? r.project.key : null}
                </TableCell>
                <TableCell className="num text-right whitespace-nowrap" data-testid="invoice-row-total">
                  {/* A credit note's total with its minus sign (C77 (a)). */}
                  {formatMoney(locale, minorToNumber(signed(r.total, r.kind)), r.currency)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </DataTable>
  );
}

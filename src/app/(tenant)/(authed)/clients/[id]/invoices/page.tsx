import { ReceiptTextIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { EmptyState, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { requireTenantContext } from "@/members/tenant-context";
import { INVOICE_LIST_LIMIT, listInvoices } from "@/modules/invoicing";

import { InvoiceOwed } from "../../../invoices/invoice-owed";
import { InvoiceTable } from "../../../invoices/invoice-table";
import { loadClient } from "../data";

/**
 * The client's Invoices tab (slice 154; founder decision C119): everything this
 * client has been billed, in the one invoices table (`/invoices`'s), what of it is
 * still to be paid, and a way to make a new one. The tab exists for `invoice:view`
 * on all four gates and a DIRECT assignment (the client loader's cap — an invoice
 * is the client's, as a contract is); a member without them gets a 404 (UI.md §7.3).
 */
export default async function ClientInvoicesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await loadClient(id);
  if (!client.caps.viewInvoices) notFound();
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("clients.invoices");
  const listed = await listInvoices({ tenantId: membership.tenantId, actor }, { clientId: client.id });
  const make = client.caps.createInvoices ? (
    <Button asChild size="sm" variant="outline">
      <Link href={`/invoices?client=${client.id}#new-invoice`}>{t("new")}</Link>
    </Button>
  ) : null;

  return (
    <SectionCard
      title={t("title")}
      description={<InvoiceOwed owed={listed.owed} none={t("description")} />}
      contentClassName={listed.rows.length === 0 ? undefined : "p-0"}
    >
      {listed.rows.length === 0 ? (
        make ? (
          <EmptyState variant="empty" icon={ReceiptTextIcon} title={t("empty")} body={t("emptyBody")} action={make} />
        ) : (
          <EmptyState variant="filtered" icon={ReceiptTextIcon} title={t("empty")} />
        )
      ) : (
        <>
          {make ? <div className="border-b border-border px-4 py-3">{make}</div> : null}
          <InvoiceTable rows={listed.rows} showClient={false} label={t("title")} />
          {listed.more ? (
            <p className="px-4 py-3 text-xs text-muted-foreground" data-testid="client-invoices-limited">
              {t("limited", { limit: INVOICE_LIST_LIMIT })}
            </p>
          ) : null}
        </>
      )}
    </SectionCard>
  );
}

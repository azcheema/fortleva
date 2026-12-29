import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { Callout, EntityTile, Page, PageHeader, StatusBadge } from "@/components/semantic";
import { TabNav } from "@/components/tab-nav";

import { loadClient } from "./data";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const client = await loadClient(id);
  return { title: client.name };
}

/**
 * /clients/[id] shell: name + status and the tabs (UI.md §3.1), in the order somebody
 * comes to need them (slice 158): who they are, the work, what is kept for them, and
 * the money.
 */
export default async function ClientLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  const { id } = await params;
  const client = await loadClient(id);
  const t = await getTranslations("clients");
  const base = `/clients/${client.id}`;

  const tabs = [
    { href: base, label: t("tabs.overview"), exact: true },
    { href: `${base}/contacts`, label: t("tabs.contacts") },
    ...(client.caps.viewProjects ? [{ href: `${base}/projects`, label: t("tabs.projects") }] : []),
    // Directly assigned: the files. Through a project only: the tab says
    // where the files live. Either way only with `document:view` on all
    // four gates — the documentation module switched off hides it.
    ...(client.caps.viewDocumentsAnyScope ? [{ href: `${base}/files`, label: t("tabs.files") }] : []),
    // 3V: the client's logins and keys, behind the vault's own door (C52).
    ...(client.caps.viewCredentials ? [{ href: `${base}/vault`, label: t("tabs.vault") }] : []),
    // 3V: the client's domains, hosting, certificates and licences — not
    // behind the vault's door, since nothing on it is a secret.
    ...(client.caps.viewAssets ? [{ href: `${base}/assets`, label: t("tabs.assets") }] : []),
    // 2T: Service rows presented as agreements, with their rate cards
    // and this month's consumption (UI.md §3.1).
    ...(client.caps.viewServices ? [{ href: `${base}/agreements`, label: t("tabs.agreements") }] : []),
    // Phase 4 slice 112c: the client's contracts — written in Fortleva or
    // signed elsewhere and put in — for `contract:view` and a direct assignment.
    ...(client.caps.viewContracts ? [{ href: `${base}/contracts`, label: t("tabs.contracts") }] : []),
    // Slice 154: what the client has been billed, and what of it is unpaid —
    // for `invoice:view` and a direct assignment.
    ...(client.caps.viewInvoices ? [{ href: `${base}/invoices`, label: t("tabs.invoices") }] : []),
    // Phase 6 slice 115 (C91): the client's monthly reports — uploaded,
    // published to their portal, hidden again — for `document:view` +
    // `report:view` and a direct assignment.
    ...(client.caps.viewReports ? [{ href: `${base}/reports`, label: t("tabs.reports") }] : []),
  ];

  return (
    <Page>
      <PageHeader
        title={
          // No truncate: §9 forbids clipping a title, and PageHeader
          // stacks below md precisely so the h1 can wrap instead.
          <span className="flex min-w-0 items-center gap-2.5">
            <EntityTile id={client.id} name={client.name} size="lg" />
            <span className="min-w-0">{client.name}</span>
          </span>
        }
        badges={<StatusBadge domain="clientStatus" value={client.status} />}
        description={[client.orgNr, client.city].filter(Boolean).join(" · ") || undefined}
      />
      {client.status === "ARCHIVED" ? (
        <Callout tone="caution" role="status" className="mt-4">
          {t("overview.archivedBanner")}
        </Callout>
      ) : null}
      {!client.direct ? (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          {t("overview.liftedNotice")}
        </p>
      ) : null}
      <TabNav tabs={tabs} className="mt-4" />
      <div className="mt-4">{children}</div>
    </Page>
  );
}

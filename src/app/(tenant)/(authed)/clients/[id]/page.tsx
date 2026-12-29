import { getLocale, getTranslations } from "next-intl/server";

import { readContactSignIns } from "@/clients/contact-sign-ins";
import { listAssignableMembers } from "@/clients/service";
import { AssignmentsPanel } from "@/components/assignments-panel";
import { SectionCard, VisibilityBadge } from "@/components/semantic";
import { withTenant } from "@/db";
import { countryName } from "@/lib/countries";
import { requireTenantContext } from "@/members/tenant-context";
import { undeliverableAmong } from "@/notify/undeliverable";

import { resolveWeekContext } from "../../time/week-context";
import { assignClientMemberAction, unassignClientMemberAction } from "./actions";
import { loadClient, loadGlance } from "./data";
import { ClientFacts } from "./overview-facts";
import { ArchiveClientControl, ClientCardForm, ClientNotesForm } from "./overview-forms";
import { ClientWaiting } from "./overview-waiting";

/**
 * THE CLIENT'S FIRST PAGE (slice 158): how it stands with them, then what is waiting and
 * for whom, then who they are — where a form with eleven fields stood. It is built as a
 * project's first page is (C120 (b)), so that who has learned one has learned both.
 *
 *  1. At most four facts across the page, each a link to its tab (`ClientFacts`).
 *  2. What waits for the team and what waits for the client, over all their projects,
 *     files, invoices and contracts (`ClientWaiting`). An archived client has no such card.
 *  3. Beside it the company as it stands on an invoice, and who on the team has the client.
 *
 * The order on a phone is the order in the markup.
 */
export default async function ClientOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await loadClient(id);
  const { membership, actor } = await requireTenantContext();
  const [t, tAssign, tCommon, locale, { today, timezone }] = await Promise.all([
    getTranslations("clients"),
    getTranslations("assignments"),
    getTranslations("common"),
    getLocale(),
    resolveWeekContext(),
  ]);
  const archived = client.status === "ARCHIVED";
  const glance = await loadGlance(client.id, today);
  const invited = archived ? [] : client.contacts.filter((c) => c.portalStatus === "INVITED");
  // Whether an invitation still works is for those who can send another (C46): others read
  // that the person has not come in yet, and no more.
  const signIns =
    client.caps.manageContacts && invited.length > 0
      ? await readContactSignIns({ tenantId: membership.tenantId, actor }, client.id)
      : null;
  // Whether mail reaches them at all is for every reader, as on the Contacts tab (C71 (d)).
  const blocked =
    invited.length > 0
      ? await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
          undeliverableAmong(
            tx,
            invited.map((c) => c.email),
          ),
        )
      : new Set<string>();

  const members = client.caps.manageAssignments
    ? await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, listAssignableMembers)
    : [];

  const assign = async (memberId: string) => {
    "use server";
    const name = members.find((m) => m.memberId === memberId)?.name ?? "";
    return assignClientMemberAction(client.id, memberId, name);
  };
  const unassign = async (memberId: string) => {
    "use server";
    const name = client.assignments.find((m) => m.memberId === memberId)?.name ?? "";
    return unassignClientMemberAction(client.id, memberId, name);
  };

  return (
    <div className="flex flex-col gap-6">
      <ClientFacts client={client} glance={glance} today={today} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-2">
          {archived ? null : (
            <ClientWaiting
              client={client}
              glance={glance}
              signIns={signIns}
              blocked={blocked}
              today={today}
              timeZone={timezone}
            />
          )}
          {client.internalNotes !== undefined ? (
            <SectionCard
              title={t("overview.notes")}
              description={t("overview.notesHint")}
              actions={<VisibilityBadge value="INTERNAL" />}
            >
              <ClientNotesForm client={client} />
            </SectionCard>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <SectionCard id="company" title={t("overview.company")}>
            <ClientCardForm
              client={client}
              country={client.countryCode ? countryName(client.countryCode, locale) : null}
              editable={client.caps.edit}
            />
          </SectionCard>
          {/* The "no presence, no activity" promise is a property of the
              card, not a footnote under its list (UI.md rule 14). */}
          <SectionCard title={tAssign("title")} description={tAssign("noPresence")}>
            <AssignmentsPanel
              assigned={client.assignments}
              members={members}
              canManage={client.caps.manageAssignments}
              assign={assign}
              unassign={unassign}
              emptyTitle={tAssign("empty")}
              emptyDescription={tAssign("emptyDescription")}
              emptyForbidden={tAssign("emptyForbidden")}
            />
          </SectionCard>
        </div>
      </div>

      {client.caps.delete ? (
        // A page-level destructive is not a row action and not a button
        // floating on the canvas: it gets its own footer card, one line
        // of consequence, and an outline resting weight (§5.9).
        <SectionCard title={tCommon("danger.title")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-muted-foreground">
              {t("overview.dangerDescription")}
            </p>
            <ArchiveClientControl client={client} />
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}

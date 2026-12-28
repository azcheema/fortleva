import type { TenantDb } from "@/db";

/** Somebody who may answer when the agency asks its client to approve something. */
export type Approver = {
  readonly name: string;
  /** Invited, and has not signed in yet: they can answer once they do. */
  readonly invited: boolean;
};

/**
 * WHO AT A CLIENT MAY APPROVE: its MAIN contacts, whom AUTHZ §8 gives
 * `portal.version.approve` and `portal.deliverable.approve`, who are in the
 * portal or on their way into it. Nobody else can answer, however many people
 * the client has — which is why the ask names them.
 *
 * A plain read under the member's own RLS; the caller has asked for the code.
 */
export async function readApprovers(tx: TenantDb, tenantId: string, clientId: string): Promise<Approver[]> {
  const rows = await tx.contact.findMany({
    where: {
      tenantId,
      clientId,
      portalProfile: "CONTACT_PRIMARY",
      portalStatus: { in: ["ACTIVE", "INVITED"] },
      invitedAt: { not: null },
    },
    select: { name: true, portalStatus: true },
    // Those who are in already come first (the enum's own order, backwards).
    orderBy: [{ portalStatus: "desc" }, { name: "asc" }, { id: "asc" }],
    take: 20,
  });
  return rows.map((row) => ({ name: row.name, invited: row.portalStatus === "INVITED" }));
}

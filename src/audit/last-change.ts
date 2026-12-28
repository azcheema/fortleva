import type { TenantDb } from "@/db";

import type { AuditAction } from "./catalog";

/** Who last did one audited thing, and when. `by` is null for somebody who has left the workspace since; null while nobody has done it. */
export type LastChange = { readonly by: string | null; readonly at: Date } | null;

/** The newest row of one audit action: "Last changed by …" under a card that asks for a code. */
export async function lastChange(tx: TenantDb, tenantId: string, action: AuditAction): Promise<LastChange> {
  const rows = await tx.$queryRaw<{ actor_id: string | null; at: Date }[]>`
    SELECT a.actor_id, a.created_at AS at
    FROM audit_event a
    WHERE a.tenant_id = ${tenantId} AND a.action = ${action}
    ORDER BY a.created_at DESC
    LIMIT 1`;
  const last = rows[0];
  if (!last) return null;
  const by = last.actor_id
    ? await tx.member.findFirst({ where: { id: last.actor_id }, select: { user: { select: { name: true } } } })
    : null;
  return { by: by?.user.name ?? null, at: last.at };
}

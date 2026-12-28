import { cache } from "react";

import { withTenant } from "@/db";
import { parseConfirmedReplyAddress, REPLY_TO_KEY } from "@/notify/reply-address-resolve";
import { PORTAL_PREF_KEYS, privacyPageUrl } from "@/preferences/config";

/**
 * WHOSE PORTAL THIS IS: what a workspace calls itself towards its clients
 * (slice 151; founder decision C119 (a)). The portal's head and foot, its page
 * titles and its sentences all read it here.
 *
 * WHY THIS IS A SYSTEM READ, AND WHAT KEEPS IT ONE THAT IS SAFE. `tenant` and
 * `tenant_preference` carry `portal_deny`, so a contact's own read of either
 * gives no row at all (`./module-gates.ts`). The rule that a portal read never
 * runs as the system is about PROJECTIONS: a list of a client's things built
 * without the database's own gate. Nothing here belongs to a client. It is three
 * strings, each one the workspace wrote for its clients to see, and the reader
 * names no client, no project and no person:
 *   - `name`: what the workspace calls itself;
 *   - `contactEmail`: the reply address, and only one its own mailbox has
 *     CONFIRMED. A mail falls back on the owner's sign-in address, which
 *     somebody who was mailed may answer; a page does not print it;
 *   - `privacyUrl`: the agency's own privacy page, https only.
 *
 * The id is the signed-in contact's own workspace (or, under View-as, the
 * member's), never one the browser sent.
 */
export type AgencyFace = {
  readonly name: string;
  readonly contactEmail: string | null;
  readonly privacyUrl: string | null;
};

export async function readAgencyFace(tenantId: string): Promise<AgencyFace> {
  return withTenant(tenantId, { type: "system" }, async (tx) => {
    // In sequence: two legs of one transaction would share its one connection.
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
    const rows = await tx.tenantPreference.findMany({
      where: { tenantId, key: { in: [REPLY_TO_KEY, PORTAL_PREF_KEYS.privacyUrl] } },
      select: { key: true, value: true },
    });
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    return {
      name: tenant.name,
      contactEmail: parseConfirmedReplyAddress(stored.get(REPLY_TO_KEY))?.email ?? null,
      privacyUrl: privacyPageUrl(stored.get(PORTAL_PREF_KEYS.privacyUrl)),
    };
  });
}

/** Once per request: the frame, the title and every sentence ask. */
export const agencyFace = cache(readAgencyFace);

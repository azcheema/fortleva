import { notFound } from "next/navigation";
import { cache } from "react";

import { AuthzError } from "@/authz/errors";
import { handleAuthzRedirect } from "@/authz/redirects";
import { readClientGlance, type ClientGlance } from "@/clients/glance";
import { getClient, type ClientDetail } from "@/clients/service";
import { requireTenantContext } from "@/members/tenant-context";

/** Out of scope, missing, or no permission ⇒ 404 — never 403 (UI.md §7.3, AUTHZ.md §4). */
async function orNotFound<T>(clientId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    handleAuthzRedirect(e, `/clients/${clientId}`);
    if (e instanceof AuthzError) notFound();
    throw e;
  }
}

/**
 * Per-request memoised client detail shared by the [id] layout and its
 * tab pages (one service call, one set of scope checks). A missing
 * permission renders 404 like a missing client: the nav hides the entry,
 * and a direct URL must not confirm the client exists.
 */
export const loadClient = cache(async (clientId: string): Promise<ClientDetail> => {
  const { membership, actor } = await requireTenantContext();
  return orNotFound(clientId, () => getClient({ tenantId: membership.tenantId, actor }, clientId));
});

/** How it stands with the client, for the Overview alone: `today` is the reader's day. */
export async function loadGlance(clientId: string, today: string): Promise<ClientGlance> {
  const { membership, actor } = await requireTenantContext();
  return orNotFound(clientId, () => readClientGlance({ tenantId: membership.tenantId, actor }, clientId, today));
}

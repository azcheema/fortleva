import { notFound } from "next/navigation";
import { cache } from "react";

import { AuthzError } from "@/authz/errors";
import { handleAuthzRedirect } from "@/authz/redirects";
import { requireTenantContext } from "@/members/tenant-context";
import { readProjectGlance, type ProjectGlance } from "@/projects/glance";
import { getProjectByKey, type ProjectDetail } from "@/projects/service";

/** Out of scope, missing, or no permission ⇒ 404 (UI.md §7.3). */
async function orNotFound<T>(key: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    handleAuthzRedirect(e, `/projects/${key}`);
    if (e instanceof AuthzError) notFound();
    throw e;
  }
}

/**
 * Per-request memoised project detail shared by the [key] layout and its
 * tab pages.
 */
export const loadProject = cache(async (key: string): Promise<ProjectDetail> => {
  const { membership, actor } = await requireTenantContext();
  return orNotFound(key, () => getProjectByKey({ tenantId: membership.tenantId, actor }, key));
});

/** How it is going, for the Overview alone: `today` is the reader's day. */
export async function loadGlance(project: ProjectDetail, today: string): Promise<ProjectGlance> {
  const { membership, actor } = await requireTenantContext();
  return orNotFound(project.key, () => readProjectGlance({ tenantId: membership.tenantId, actor }, project.id, today));
}

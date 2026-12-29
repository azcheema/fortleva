import type { Metadata } from "next";
import { LockIcon, PlusIcon, ShieldIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { resolvePermissions } from "@/authz/authorize";
import { PERMISSIONS_IN_USE } from "@/authz/catalog";
import { AuthzError } from "@/authz/errors";
import { PERMISSION_AREAS } from "@/authz/permission-areas";
import { JumpLink } from "@/components/jump-link";
import { Disclosure, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { BUILT_IN_ROLES, inRoleOrder, nameOfPermission, wordsOfRole } from "@/members/role-words";
import { listRoles, type RoleSummary } from "@/members/roles";
import { cloneCodesForTemplate } from "@/members/templates";
import { requireTenantContext } from "@/members/tenant-context";

import { CreateRoleForm, DeleteRoleForm, RolePermissionsForm, type PermissionGroup } from "./role-forms";

/** What a copy of each built-in role begins with. Whoever makes it must hold all of that (`createRole`). */
const COPIES = BUILT_IN_ROLES.map((key) => ({ key, codes: cloneCodesForTemplate(key) }));
const SHOWN = new Set(PERMISSIONS_IN_USE.map((perm) => perm.code));

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("roles");
  return { title: t("shortTitle") };
}

/**
 * /settings/roles: what each role may do, in words a person knows (slice 158).
 *
 * The page listed a hundred and more codes ("work_item:triage_decline") under
 * the names of the product's modules, thirteen of them guarding nothing, and
 * nothing said what a Manager is for. Now each of the four that come with
 * Fortleva has a sentence, and what a role may do is a list by the part of the
 * product it is about (`permission-areas.ts`). A code that guards nothing is
 * neither listed nor counted; a copied role may still hold one, and keeps it.
 */
export default async function RolesPage() {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("roles");
  const tMay = await getTranslations("permissions");
  const tCommon = await getTranslations("common");

  const data = await withTenant(
    membership.tenantId,
    { type: "member", id: membership.memberId },
    async (tx) => {
      let roles: RoleSummary[] | null = null;
      try {
        roles = await listRoles(tx, membership.tenantId, actor);
      } catch (e) {
        if (!(e instanceof AuthzError)) throw e;
      }
      // One read answers the page's codes, after `listRoles`' own
      // gate — it was three at once, two `isAuthorized` legs beside a raw
      // read of the roles, on this transaction's one connection
      // (AGENTS.md's `Promise.all` trap; `authz-batches.test.ts`).
      const perms = await resolvePermissions(tx, actor, [
        "role:create",
        "role:delete",
        "role:edit",
        ...new Set(COPIES.flatMap((copy) => copy.codes)),
      ]);
      return {
        roles,
        canCreate: perms.allowed.has("role:create"),
        canDelete: perms.allowed.has("role:delete"),
        // role:edit is ✦: show the editor to anyone the step-up would let
        // through; a stale or missing factor is handled by the step-up
        // redirect on save (AUTHZ.md §7.5). It used to read the raw set,
        // which an impersonating admin's view-only limit never touched.
        canEdit: perms.allowed.has("role:edit") || perms.afterStepUp.has("role:edit"),
        // A copy nobody here could make is not offered: an admin's own role
        // cannot run a project, so a copy of Employee was refused each time.
        copies: COPIES.filter((copy) => copy.codes.every((code) => perms.allowed.has(code))).map((copy) => copy.key),
      };
    },
  );

  if (!data.roles) {
    return (
      <Page width="form">
        <PageHeader title={t("shortTitle")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState
              variant="forbidden"
              title={tCommon("forbiddenTitle")}
              body={t("noPermission")}
            />
          </SectionCard>
        </div>
      </Page>
    );
  }

  const groups: PermissionGroup[] = PERMISSION_AREAS.map(({ area, permissions }) => ({
    title: t(`areas.${area}`),
    permissions: permissions.map((perm) => ({
      code: perm.code,
      name: nameOfPermission(tMay, perm.code),
      requiresMfa: perm.requiresMfa,
    })),
  }));
  const builtIn = (key: string) => wordsOfRole(t, { name: key, isSystem: true, templateKey: key }).name;

  return (
    // Form width, like every other settings page: Roles rendered a
    // ~1030px column while its siblings rendered ~670px, so moving
    // between two adjacent sub-nav items jumped the content column
    // 180px wider and 180px left (UI.md §10.8).
    <Page width="form">
      <PageHeader
        title={t("shortTitle")}
        description={t("intro")}
        actions={
          data.canCreate ? (
            <Button asChild size="sm">
              <JumpLink to="new-role">
                <PlusIcon />
                {t("create.title")}
              </JumpLink>
            </Button>
          ) : null
        }
      />

      <ul className="mt-6 flex flex-col gap-4">
        {inRoleOrder(data.roles).map((role) => {
          const { name, what } = wordsOfRole(t, role);
          return (
            <li key={role.id}>
              <SectionCard
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {name}
                    {/* System vs custom is the first thing to know about a role:
                        one is the platform template and read-only, the other is
                        this workspace's own. Badge shape and glyph say which. */}
                    {role.isSystem ? (
                      <Badge variant="neutral">
                        <LockIcon aria-hidden="true" />
                        {t("badge.system")}
                      </Badge>
                    ) : (
                      <Badge variant="outline">
                        <ShieldIcon aria-hidden="true" />
                        {t("badge.custom")}
                      </Badge>
                    )}
                  </span>
                }
                description={
                  <>
                    {!role.isSystem && role.clonedFromKey ? (
                      <>
                        {t("copiedFrom", { name: builtIn(role.clonedFromKey) })}
                        {" · "}
                      </>
                    ) : null}
                    <span className="num">{tCommon("members", { count: role.holderCount })}</span>
                  </>
                }
                actions={
                  data.canDelete && !role.isSystem && role.holderCount === 0 ? (
                    <DeleteRoleForm roleId={role.id} name={name} />
                  ) : null
                }
                contentClassName="flex flex-col gap-2"
              >
                {what ? <p className="text-sm text-muted-foreground">{what}</p> : null}
                {/* This is the card's only interaction, so it is the
                    product's one 28px disclosure trigger, not a grey word
                    at the bottom of the card. */}
                <Disclosure
                  label={t("mayDo", {
                    granted: role.codes.filter((code) => SHOWN.has(code)).length,
                    total: SHOWN.size,
                  })}
                >
                  <RolePermissionsForm
                    role={{ id: role.id, isSystem: role.isSystem, codes: role.codes }}
                    groups={groups}
                    canEdit={data.canEdit}
                    canCopy={data.canCreate && data.copies.some((key) => key === role.templateKey)}
                  />
                </Disclosure>
              </SectionCard>
            </li>
          );
        })}
      </ul>

      {data.canCreate ? (
        <div className="mt-6">
          <SectionCard id="new-role" title={t("create.title")}>
            <CreateRoleForm copies={data.copies.map((key) => ({ key, name: builtIn(key) }))} />
          </SectionCard>
        </div>
      ) : null}
    </Page>
  );
}

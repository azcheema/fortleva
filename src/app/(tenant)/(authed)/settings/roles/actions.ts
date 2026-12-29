"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { ROLE_TEMPLATES, type TemplateKey } from "@/authz/catalog";
import { handleAuthzRedirect } from "@/authz/redirects";
import { messageForError, type FormResult } from "@/lib/server-actions";
import { EscalationDenied } from "@/members/guards";
import { beyondYours } from "@/members/role-words";
import { changeRolePermissions, createRole, deleteRole } from "@/members/roles";
import { requireTenantContext } from "@/members/tenant-context";

export type RoleFormState = { ok: boolean; message: string } | null;

const PATH = "/settings/roles";
const uuid = z.uuid();
const templateKeys = ROLE_TEMPLATES.map((t) => t.templateKey) as [TemplateKey, ...TemplateKey[]];

/** MFA_REQUIRED → step-up/enrolment redirect (role:edit is ✦); other denials inline, in the reader's language. */
async function run(fn: () => Promise<string>): Promise<FormResult> {
  try {
    const message = await fn();
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (e) {
    handleAuthzRedirect(e, PATH, true);
    const message =
      e instanceof EscalationDenied
        ? beyondYours(await getTranslations("roles"), await getTranslations("permissions"), e.audit.codes ?? [])
        : await messageForError(e);
    if (message) return { ok: false, message };
    throw e;
  }
}

const createSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional(),
  templateKey: z.union([z.literal(""), z.enum(templateKeys)]),
});

export async function createRoleAction(
  _prev: RoleFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("roles");
  const tCommon = await getTranslations("common");
  const parsed = createSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") ?? undefined,
    templateKey: formData.get("templateKey") ?? "",
  });
  if (!parsed.success) {
    return { ok: false, message: tCommon("invalidInput") };
  }
  return run(async () => {
    await createRole({
      tenantId: membership.tenantId,
      actor,
      name: parsed.data.name,
      description: parsed.data.description,
      templateKey: parsed.data.templateKey || null,
    });
    return t("create.created", { name: parsed.data.name });
  });
}

const codesOf = (formData: FormData, name: "grant" | "revoke") =>
  z.array(z.string().max(80)).safeParse(formData.getAll(name).map(String));

/** The boxes that were changed, and only those (`useTicks`). */
export async function changeRolePermissionsAction(
  _prev: RoleFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("roles");
  const tCommon = await getTranslations("common");
  const roleId = uuid.safeParse(formData.get("roleId"));
  const grant = codesOf(formData, "grant");
  const revoke = codesOf(formData, "revoke");
  if (!roleId.success || !grant.success || !revoke.success) return { ok: false, message: tCommon("invalidInput") };
  return run(async () => {
    const r = await changeRolePermissions({
      tenantId: membership.tenantId,
      actor,
      roleId: roleId.data,
      grant: grant.data,
      revoke: revoke.data,
    });
    const n = r.granted.length + r.revoked.length;
    return n === 0
      ? t("noChanges")
      : t("updated", { granted: r.granted.length, revoked: r.revoked.length });
  });
}

export async function deleteRoleAction(
  _prev: RoleFormState,
  formData: FormData,
): Promise<FormResult> {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("roles");
  const tCommon = await getTranslations("common");
  const roleId = uuid.safeParse(formData.get("roleId"));
  if (!roleId.success) return { ok: false, message: tCommon("invalidInput") };
  return run(async () => {
    await deleteRole({ tenantId: membership.tenantId, actor, roleId: roleId.data });
    return t("deleted");
  });
}

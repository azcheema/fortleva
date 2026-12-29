import type { getTranslations } from "next-intl/server";

import { ROLE_TEMPLATES, type TemplateKey } from "@/authz/catalog";
import { PERMISSION_AREAS } from "@/authz/permission-areas";

/**
 * WHAT A ROLE IS CALLED, AND WHAT IT IS FOR (slice 158).
 *
 * The four that come with Fortleva are rows with a name, and nobody can change
 * them (AUTHZ.md §7.2). The name they were made with is English, and the
 * owner's is "CEO", while every sentence in the product says "owner": "Ask an
 * owner", and no page said that the CEO is one. So their name and the sentence
 * about them are messages, in the reader's language, and the row's own name is
 * for the database, the audit log and the export alone.
 *
 * A workspace's own role keeps the name and the description it was given.
 */
export type RoleWords = Awaited<ReturnType<typeof getTranslations<"roles">>>;
export type PermissionWords = Awaited<ReturnType<typeof getTranslations<"permissions">>>;

export type RoleRow = {
  readonly name: string;
  readonly description?: string | null;
  readonly isSystem: boolean;
  readonly templateKey: string | null;
};

/** From the one who may do most to the one who may do least: the catalogue's own order. */
export const BUILT_IN_ROLES: readonly TemplateKey[] = ROLE_TEMPLATES.map((tpl) => tpl.templateKey);

const builtIn = (role: Pick<RoleRow, "isSystem" | "templateKey">): TemplateKey | undefined =>
  role.isSystem ? BUILT_IN_ROLES.find((key) => key === role.templateKey) : undefined;

export function wordsOfRole(t: RoleWords, role: RoleRow): { name: string; what: string | null } {
  const key = builtIn(role);
  if (!key) return { name: role.name, what: role.description?.trim() || null };
  return { name: t(`builtIn.${key}.name`), what: t(`builtIn.${key}.what`) };
}

/** Owner, Manager, Admin, Employee, and then the workspace's own, in the order they came in. */
export function inRoleOrder<T extends RoleRow>(roles: readonly T[]): T[] {
  const place = (role: T) => {
    const key = builtIn(role);
    return key ? BUILT_IN_ROLES.indexOf(key) : BUILT_IN_ROLES.length;
  };
  return [...roles].sort((a, b) => place(a) - place(b));
}

/** What a permission lets somebody do. Each name goes on where "may" left off: "See clients". */
export const nameOfPermission = (t: PermissionWords, code: string): string =>
  t(code.replace(":", ".") as Parameters<PermissionWords>[0]);

/**
 * "That takes more than you may do yourself": the first of what was missing, by
 * its name and in the page's order, and how many more. The guards say it for the
 * audit log, in English and by its code (`assertActorHoldsAll`), and the page
 * printed that. What no page shows is not named either.
 */
export function beyondYours(t: RoleWords, tMay: PermissionWords, missing: readonly string[]): string {
  const [first, ...rest] = PERMISSION_AREAS.flatMap((area) => area.permissions).filter((perm) => missing.includes(perm.code));
  if (!first) return t("beyond.unnamed");
  const what = nameOfPermission(tMay, first.code);
  return rest.length === 0 ? t("beyond.one", { what }) : t("beyond.more", { what, count: rest.length });
}

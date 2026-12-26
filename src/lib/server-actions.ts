import { getTranslations } from "next-intl/server";

import { AuthzError } from "@/authz/errors";
import { handleAuthzRedirect } from "@/authz/redirects";
import { DomainError, type DomainErrorCode } from "@/lib/domain-error";

/**
 * Server-action plumbing shared by the Phase-2 pages: run a service
 * call, translate AuthzError / DomainError into an i18n message
 * (MFA_REQUIRED becomes step-up navigation), rethrow anything else.
 * Tenant + actor always come from requireTenantContext() at the call
 * site — never from the form.
 */

export type ActionResult<T = undefined> =
  | { ok: true; value: T }
  /** `code`: which refusal it is, for a surface that has more to do than say so. */
  | { ok: false; message: string; code?: DomainMessageKey };

/** The {ok, message} shape AutoForm / FormMessage consume. */
/** `caution`: it worked, but see the message (`caution()` below). */
export type FormResult = { ok: boolean; message: string; caution?: boolean; code?: DomainMessageKey };

type AuthzMessageKey = "FORBIDDEN" | "NOT_FOUND" | "NOT_ENTITLED" | "STORAGE_FULL" | "FEATURE_DISABLED" | "DISABLED_BY_TENANT";

/**
 * Each gate's own words (AUTHZ.md §5's evaluation order): the kill-switch is
 * "temporarily unavailable", the plan "not included", the workspace's own
 * switch "someone who can switch modules can switch it on"
 * (`settings:manage_modules`). Both switches read as the plan before (slice
 * 137's follow-up ended it), sending a member to a plan that already included
 * the module.
 */
const AUTHZ_MESSAGE_KEY: Record<AuthzError["reason"], AuthzMessageKey> = {
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  NOT_ENTITLED: "NOT_ENTITLED",
  FEATURE_DISABLED: "FEATURE_DISABLED",
  DISABLED_BY_TENANT: "DISABLED_BY_TENANT",
  MFA_REQUIRED: "FORBIDDEN", // never reached: redirected first
};

/** The `domainErrors.*` key a refusal reads as — or null for anything else. */
export type DomainMessageKey = DomainErrorCode | AuthzMessageKey;

export function domainMessageKey(e: unknown): DomainMessageKey | null {
  // The plan includes files, only no more of them (`enforceStorageQuota`).
  if (e instanceof AuthzError && e.reason === "NOT_ENTITLED" && e.detail?.startsWith("maxStorageBytes")) return "STORAGE_FULL";
  if (e instanceof AuthzError) return AUTHZ_MESSAGE_KEY[e.reason];
  if (e instanceof DomainError) return e.code;
  return null;
}

export async function messageForError(e: unknown): Promise<string | null> {
  const key = domainMessageKey(e);
  if (key === null) return null;
  const t = await getTranslations("domainErrors");
  return t(key);
}

export async function runAction<T>(returnTo: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    handleAuthzRedirect(e, returnTo, true);
    const code = domainMessageKey(e);
    const message = await messageForError(e);
    if (code && message) return { ok: false, message, code };
    throw e;
  }
}

/**
 * A success the reader should not mistake for a plain one (slice 103): the act
 * happened, but something that should have followed did not — an invitation
 * saved whose mail did not go. Toasted as a warning, never a green tick.
 */
export type Caution = { readonly message: string; readonly caution: true };
export const caution = (message: string): Caution => ({ message, caution: true });

/** Same, for actions whose success is a message (AutoForm / useActionState forms). */
export async function runForm(returnTo: string, fn: () => Promise<string | Caution>): Promise<FormResult> {
  const r = await runAction(returnTo, fn);
  if (!r.ok) return r;
  return typeof r.value === "string" ? { ok: true, message: r.value } : { ok: true, message: r.value.message, caution: true };
}

/**
 * A posted text as it was typed. A browser sends each line break of a form as
 * two characters (CR LF): a text of exactly the length its field allows was
 * over the server's limit, and a key pasted into the vault came out changed.
 */
export const asTyped = (v: string): string => v.replace(/\r\n?/g, "\n");

/** FormData helpers. */
export const field = (fd: FormData, name: string): string | null => {
  const v = fd.get(name);
  if (typeof v !== "string") return null;
  return asTyped(v);
};
/** Whether this save is about that field at all: `<AutoForm>` posts the one that changed. */
export const has = (fd: FormData, name: string): boolean => fd.has(name);
/** A box as `<AutoForm>` posts it, "on" or "off"; undefined when this save is not about it. */
export const tickOf = (fd: FormData, name: string): boolean | undefined =>
  has(fd, name) ? field(fd, name) === "on" : undefined;
export const isoDate = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : "");

/**
 * A posted `<input type="date">`, STRICTLY: blank is no date; a real
 * `YYYY-MM-DD` is that day at UTC midnight; ANYTHING ELSE is `undefined`,
 * which the caller refuses. A browser's date input takes a five-digit year,
 * and read as "no date" that typo would clear the stored date and say "Saved".
 */
export function strictDateField(fd: FormData, name: string): Date | null | undefined {
  const v = field(fd, name);
  if (v === null || v === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? undefined : d;
}

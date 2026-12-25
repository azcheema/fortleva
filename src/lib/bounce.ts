import { getMessages, getTranslations } from "next-intl/server";

import { handleAuthzRedirect } from "@/authz/redirects";
import { isOwnMessage, parseBounce, withBounce, type BounceCode } from "@/lib/bounce-code";
import { noDownload, toDownload, type DownloadAnswer } from "@/lib/download";
import { domainMessageKey } from "@/lib/server-actions";

/**
 * The server half of `bounce-code.ts`: a download's refusal sent back to its
 * page as a code, and the page's lookup of that code.
 */

/** A DomainError's or an AuthzError's `domainErrors.*` key, as a code. */
export const domainBounceOf = (e: unknown): BounceCode | null => {
  const key = domainMessageKey(e);
  return key === null ? null : `domain.${key}`;
};

/**
 * Run `fn`; a refusal `codeOf` can name is told to the page's script, or sent
 * back to `returnTo` as its code when the press came before that had run
 * (`noDownload`). MFA_REQUIRED is step-up navigation first; anything unnamed is
 * thrown.
 */
export async function downloadOrBounce(
  returnTo: string,
  fn: () => Promise<{ url: string }>,
  codeOf: (e: unknown) => BounceCode | null = domainBounceOf,
): Promise<DownloadAnswer> {
  let url: string;
  try {
    ({ url } = await fn());
  } catch (e) {
    handleAuthzRedirect(e, returnTo, true);
    const code = codeOf(e);
    const message = code === null ? undefined : await bounceMessage(code);
    if (code === null || message === undefined) throw e;
    return noDownload(message, withBounce(returnTo, code));
  }
  return toDownload(url);
}

/**
 * The sentence for a page's `?error=`, or undefined — no callout — for
 * anything that is not one of our own message keys.
 */
export async function bounceMessage(raw: unknown): Promise<string | undefined> {
  const parsed = parseBounce(raw);
  if (parsed === null) return undefined;
  const messages = (await getMessages()) as { files?: { errors?: unknown }; domainErrors?: unknown };
  if (parsed.catalogue === "files") {
    if (!isOwnMessage(messages.files?.errors, parsed.key)) return undefined;
    const t = await getTranslations("files.errors");
    // A key from the address, checked against the catalogue above.
    return t(parsed.key as "notFound");
  }
  if (!isOwnMessage(messages.domainErrors, parsed.key)) return undefined;
  const t = await getTranslations("domainErrors");
  return t(parsed.key as "NOT_FOUND");
}

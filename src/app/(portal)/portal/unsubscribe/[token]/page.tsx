import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";

import { AuthShell } from "@/app/(tenant)/login/auth-shell";
import { readClientMailChoice } from "@/notify/client-mail-choice";
import { readClientMailToken } from "@/notify/client-mail-token";
import { agencyFace } from "@/portal/agency";
import { allowStrict, clientIp } from "@/ratelimit";

import { MailChoices } from "../../mail-choices";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("clientEmails");
  // A person's own link: never indexed, as the share page's.
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * `/portal/unsubscribe/[token]` — where the last line of a client person's Monday
 * summary (Phase 5 slice 101; founder decision C69) and of their mail of the same
 * day (slice 152; C119 (c)) lands: which of the two they want. The mail's RFC 8058
 * header points at `/api/client-summary/unsubscribe/<token>` instead, whose POST
 * stops that one mail in one click and whose GET comes here.
 *
 * **PUBLIC BY A PREFIX EXEMPTION** (`PORTAL_UNSUBSCRIBE_PREFIX`,
 * src/proxy.ts): stopping mail must never need a password. **GET CHANGES
 * NOTHING** — a mail scanner opens every link — and a render whose token's
 * signature holds is limited per NETWORK (it opens a tenant transaction: the
 * share page's reasoning) — never per person, so another holder of the link
 * cannot use up the person's own visits (the security review's low); a
 * forged one costs one HMAC and no limit. Only a
 * button changes a setting (`./actions.ts`): it stops the mail with the
 * link alone, and starts it again only for the person themselves, signed in
 * to their portal (C69 — nobody at the agency may).
 *
 * THE PAGE NAMES THE AGENCY AND NOBODY ELSE (slice 151; C119 (a)) — not the
 * person, their address or their company: a forwarded mail's link must not tell
 * its reader whose it was. That the agency sent it, the mail itself says.
 */
export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const t = await getTranslations("clientEmails");
  const { token } = await params;
  const who = readClientMailToken(token);
  if (!who) return <AuthShell plane="portal" agency={null} title={t("deadTitle")} description={t("dead")} />;
  if (!(await allowStrict("mail.client_summary_open", clientIp(await headers())))) {
    return <AuthShell plane="portal" agency={null} title={t("tooManyTitle")} description={t("tooMany")} />;
  }
  const choice = await readClientMailChoice(token);
  if (!choice) return <AuthShell plane="portal" agency={null} title={t("deadTitle")} description={t("dead")} />;
  const agency = await agencyFace(who.tenantId);
  return (
    <AuthShell plane="portal" agency={agency} title={t("title")} description={t("lead", { agency: agency.name })}>
      <MailChoices token={token} choice={choice} agency={agency.name} here={`/portal/unsubscribe/${token}`} />
    </AuthShell>
  );
}

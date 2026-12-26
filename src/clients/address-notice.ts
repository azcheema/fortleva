import type { TenantDb } from "@/db";
import { send, type MailMessage } from "@/mailer";
import { resolveReplyAddress } from "@/notify/reply-address-resolve";

/**
 * THE MAILBOX THAT NO LONGER OPENS THE PORTAL IS TOLD (slice 144). A client's
 * person whose address was changed is signed out, and the sign-in page answers
 * them only that it could not sign them in; when the new address holds a slip of
 * the keyboard, its invitation goes to nobody. So the old one learns that it was
 * changed, and by whom to ask: the agency, never the new address, and never which
 * member did it.
 *
 * It carries no link and no code, so a reply is welcome and goes to the agency
 * (`resolveReplyAddress`): in a file of its own because `contact-access.ts`,
 * whose invitation is a live link, may not resolve one (C68 (j)).
 *
 * Made in the change's own transaction, sent once the member has their answer;
 * one that does not go changes nothing, and the log says so.
 */
export type FormerAddressMail = MailMessage;

export async function formerAddressMail(
  tx: TenantDb,
  tenantId: string,
  person: { readonly name: string; readonly email: string; readonly locale: string | null },
): Promise<FormerAddressMail> {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true, defaultLocale: true } });
  const replyTo = await resolveReplyAddress(tx, tenantId);
  const agency = tenant.name;
  const said =
    (person.locale ?? tenant.defaultLocale) === "sv"
      ? {
          subject: `Din inloggning till kundportalen hos ${agency}`,
          text:
            `Hej ${person.name},\n\n` +
            `${agency} har bytt adressen du loggar in med i deras kundportal. Den här adressen fungerar inte längre där.\n\n` +
            `Hör av dig till ${agency} om du inte väntade dig det här.`,
        }
      : {
          subject: `Your sign-in to the client portal at ${agency}`,
          text:
            `Hello ${person.name},\n\n` +
            `${agency} has changed the address you sign in with to their client portal. This address no longer works there.\n\n` +
            `If you were not expecting this, get in touch with ${agency}.`,
        };
  return { to: person.email, ...said, ...(replyTo ? { replyTo } : {}) };
}

export async function tellFormerAddress(mail: FormerAddressMail): Promise<void> {
  try {
    await send(mail);
  } catch (e) {
    // The NAME only: a transport's message may quote the address.
    console.error(`[contact-access] the old address was not told: ${e instanceof Error ? e.name : typeof e}`);
  }
}

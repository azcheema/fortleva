import type { TenantDb } from "@/db";
import { askWaitState, type AskWaitKind } from "@/lib/ask-and-wait";
import { SEALED_MEMBER_MAIL } from "@/notify/sealed-mail-keys";

import { ASK_STAMPS, sealedClock } from "./sealed-door";
import { SEALED_RULES } from "./sealed-rules";

/**
 * IS WHAT THIS MAIL SAYS STILL TRUE? (slice 146) The vault's answer for its own
 * mails, asked as one is about to be sent, which may be days after it was made
 * (`src/notify/late-mail.ts`, the only caller: `vault-boundary.test.ts`).
 *
 * It takes the caller's transaction and gates nothing: ids go in and some of the
 * same ids come out. No client, login or reason is read.
 */

/**
 * Of these people at clients, the ones some ask for a login still waits for:
 * neither answered nor cancelled. By the person and not by the ask, for one mail
 * stands for all the asks of half a day (`ASK_MAIL_EVERY_HOURS`, `asks.ts`).
 */
export async function stillAskedForALogin(tx: TenantDb, tenantId: string, contactIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (contactIds.length === 0) return new Set();
  const open = await tx.credentialAsk.findMany({
    where: { tenantId, contactId: { in: [...contactIds] }, sentAt: null, declinedAt: null, cancelledAt: null },
    select: { contactId: true },
    distinct: ["contactId"],
  });
  return new Set(open.map((a) => a.contactId));
}

/**
 * Where the client's ask must stand for a mail's words to be true: the states
 * `sealed-reminders.ts` and the acts themselves write them in. A mail that is
 * not here says what has happened, or that there is news, and stays true.
 */
const TRUE_WHILE: Readonly<Partial<Record<string, AskWaitKind>>> = {
  [SEALED_MEMBER_MAIL.asked]: "waiting",
  [SEALED_MEMBER_MAIL.reminder]: "waiting",
  [SEALED_MEMBER_MAIL.confirmable]: "confirmable",
  [SEALED_MEMBER_MAIL.confirmed]: "opening",
  [SEALED_MEMBER_MAIL.opening]: "opening",
};

/** Of these mails about asks to open sealed logins, by their own ids, the ones whose words are true now. */
export async function sealedMailsStillTrue(
  tx: TenantDb,
  tenantId: string,
  mails: readonly { readonly id: string; readonly kind: string; readonly requestId: string | null }[],
): Promise<ReadonlySet<string>> {
  const requestIds = [...new Set(mails.flatMap((m) => m.requestId ?? []))];
  if (requestIds.length === 0) return new Set();
  const asks = await tx.sealedOpenRequest.findMany({ where: { tenantId, id: { in: requestIds } }, select: { id: true, ...ASK_STAMPS } });
  // The database's clock, by which every ask is judged.
  const now = await sealedClock(tx);
  const stateOf = new Map(asks.map((a) => [a.id, askWaitState(a, SEALED_RULES, now).kind]));
  return new Set(
    mails
      .filter((m) => {
        const state = m.requestId === null ? undefined : stateOf.get(m.requestId);
        const needed = TRUE_WHILE[m.kind];
        return state !== undefined && (needed === undefined || needed === state);
      })
      .map((m) => m.id),
  );
}

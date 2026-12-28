import { createHmac, timingSafeEqual } from "node:crypto";

import { clientSummaryLinkKey } from "@/config";

import { CLIENT_MAILS, type ClientMail } from "./client-mails";

/**
 * THE LINK THAT STOPS A CLIENT PERSON'S MAILS, PURE (Phase 5 slice 101; founder
 * decision C69; RFC 8058; the mail of the same day since slice 152, C119 (c)). No
 * database, no clock, so the unit suite covers every branch.
 *
 * THE TOKEN is `<tenantId>.<contactId>.<mac>`: the two ids say which
 * workspace to open and whose mail it is (the person pressing has no
 * session to say either), and the mac — HMAC-SHA256 over the mail it came with
 * and both ids under `clientSummaryLinkKey`, base64url — is what makes it theirs.
 * STATELESS on purpose: a link stored as a hash could not be put into the next
 * mail again, and a link minted afresh each time would kill the one in every
 * older mail, which a person who wants these to stop is entitled to use
 * (`notification_preference.unsubscribe_token_hash` stays unused — DATA_MODEL
 * §6.18 item 9). It never expires; rotating the secret voids every link.
 *
 * WHICH MAIL IT CAME WITH matters to the one-click address alone, where a mailbox
 * provider stops that mail and no other. The page shows the reader both, and takes
 * either's link for both: whoever holds one can only ever stop mail to its owner.
 *
 * ALL IT CAN EVER DO is stop or start one person's two mails, and the
 * ids in it are not secrets — so its leaking (a forwarded mail) costs that
 * person a setting they can flip back, never anything they can see.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 32 bytes of base64url, unpadded. */
const MAC = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_LENGTH = 36 + 1 + 36 + 1 + 43;

const macOf = (mail: ClientMail, tenantId: string, contactId: string): string =>
  createHmac("sha256", clientSummaryLinkKey).update(`client-${mail}:v1:${tenantId}:${contactId}`).digest("base64url");

/** The link token in one person's mail of that kind. */
export function clientMailToken(mail: ClientMail, tenantId: string, contactId: string): string {
  if (!UUID.test(tenantId) || !UUID.test(contactId)) throw new Error("notify: a stop link needs two ids");
  return `${tenantId}.${contactId}.${macOf(mail, tenantId, contactId)}`;
}

/**
 * A token from a URL → whose mails it is about and which of them it came with, or
 * null for anything that is not exactly what `clientMailToken` makes under this
 * deployment's key. Every refusal is the same `null`, and none of them reads the
 * database.
 */
export function readClientMailToken(
  raw: unknown,
): { readonly mail: ClientMail; readonly tenantId: string; readonly contactId: string } | null {
  if (typeof raw !== "string" || raw.length !== TOKEN_LENGTH) return null;
  if (raw.indexOf(".") !== 36 || raw.indexOf(".", 37) !== 73) return null;
  const tenantId = raw.slice(0, 36);
  const contactId = raw.slice(37, 73);
  const mac = raw.slice(74);
  if (!UUID.test(tenantId) || !UUID.test(contactId) || !MAC.test(mac)) return null;
  // Compared as the TEXT, not the decoded bytes: base64url's last character
  // carries two unused bits, so four spellings decode alike — and one link
  // should have one spelling.
  const given = Buffer.from(mac, "ascii");
  const mail = CLIENT_MAILS.find((m) => timingSafeEqual(given, Buffer.from(macOf(m, tenantId, contactId), "ascii")));
  return mail === undefined ? null : { mail, tenantId, contactId };
}

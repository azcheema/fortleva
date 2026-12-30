import { record } from "@/audit/record";
import { deny } from "@/authz/errors";
import { withTenant } from "@/db";
import { assertDownloadBudget } from "@/documents/download-budget";
import { fail, isDeadlock, isLockTimeout } from "@/lib/domain-error";
import { attachmentDisposition } from "@/lib/http-download";
import { retryOnContention } from "@/lib/retry";
import { raiseDoorAlarm, type PasswordCheck } from "@/modules/vault";
import { authorizePortal, withPortalRead, type PortalPrincipal } from "@/portal";
import { lockContactBudget } from "@/portal/contact-budget-lock";
import { allow } from "@/ratelimit";
import { getStorage } from "@/storage";

import { uploadedContractPdfName } from "./print";
import { sentToFormerAddress } from "./signer-address";

/**
 * THE CONTRACTS MODULE'S PORTAL BROKER — what a client's contract needs that a
 * contact's own transaction cannot do:
 *   - its PDFs (`resolvePortalContractPdf`; Phase 4 slice 112b2, founder
 *     decision C85 (b)): `file_object` is class A. The PDF AS SENT, once the
 *     contract was sent; the SIGNED COPY, once it is signed (the client's is in
 *     their portal);
 *   - the password a signature asks for (`confirmSignerPassword`; slice 159,
 *     founder decision C121 (c)): counted, and a wrong one written down. The
 *     signature itself is the contact's own write (`portal-sign.ts`).
 *
 * Each proves the contract under the CONTACT first —
 * `authorizePortal(…, { kind: "contract" })`, whose probe `contract`'s
 * `portal_gate` and `portal_contract_primary` answer (the client's own, sent, a
 * main contact) — and only then opens a SYSTEM transaction
 * (`src/portal/brokered-writes.test.ts` pins the order). The PDF's restates the
 * gate's every term on the row it reads; the password's reads nothing but this
 * person's own count. Mirrors the invoice broker
 * (`src/modules/invoicing/portal-writes.ts`).
 */

/** Presigned GETs live this long (SECURITY §5); the documents' own. */
const GET_EXPIRES_SEC = 60;
/** A client pressing a button is told to try again rather than parked. */
const PORTAL_LOCK_WAIT_MS = 3000;

export type PortalContractPdfKind = "sent" | "signed";

/**
 * DOWNLOAD A SENT CONTRACT'S PDF, OR ITS SIGNED COPY (`portal.contract.view`) —
 * the archived bytes, as a short-lived off-origin link with
 * `Content-Disposition: attachment` (SECURITY §5), audited to the CONTACT
 * (`contract.pdf_downloaded`) BEFORE the link is minted, on the contact's one
 * download budget (shared with files and invoices). A PDF not made yet (the
 * jobs route's sweep makes it within minutes) answers NOT_FOUND like
 * everything else on this plane — the page offers the button only once the
 * projection says the file is there.
 */
export async function resolvePortalContractPdf(
  principal: PortalPrincipal,
  contractId: string,
  kind: PortalContractPdfKind,
): Promise<{ readonly url: string; readonly filename: string }> {
  // The belt every broker carries: an empty id never reaches a system `where`.
  if (!contractId) fail("INVALID_INPUT", "contract");
  if (kind !== "sent" && kind !== "signed") fail("INVALID_INPUT", "kind");
  if (!(await allow("portal.document_download", principal.contactId))) fail("DOWNLOAD_RATE_LIMITED", "front filter");

  await withPortalRead(principal, (tx) => authorizePortal(tx, principal, "portal.contract.view", { kind: "contract", contractId }));

  const download = () =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        await assertDownloadBudget(tx, principal.tenantId, principal.contactId);
        const contract = await tx.contract.findFirst({
          where: {
            id: contractId,
            // `portal_gate`'s terms, restated for a SYSTEM read — and SIGNED
            // for the signed copy. A contract signed elsewhere (slice 112c)
            // only while SHOWN, and only its signed copy: it has no PDF as sent.
            tenantId: principal.tenantId,
            clientId: principal.clientId,
            status: kind === "signed" ? "SIGNED" : { not: "DRAFT" },
            OR:
              kind === "signed"
                ? [
                    { origin: "WRITTEN", sentAt: { not: null } },
                    { origin: "UPLOADED", shownToClient: true },
                  ]
                : [{ origin: "WRITTEN", sentAt: { not: null } }],
          },
          select: {
            id: true,
            title: true,
            origin: true,
            pdfFile: { select: { id: true, r2Key: true, originalFilename: true, status: true } },
            signedPdf: { select: { id: true, r2Key: true, originalFilename: true, status: true } },
          },
        });
        const file = kind === "signed" ? contract?.signedPdf : contract?.pdfFile;
        if (!contract || !file || file.status !== "COMMITTED") return deny("NOT_FOUND", "contract pdf");
        await record(tx, {
          action: "contract.pdf_downloaded",
          targetType: "Contract",
          targetId: contract.id,
          // The contact, not the system transaction (`record()`'s own note).
          brokeredForContactId: principal.contactId,
          // Ids only, never the file name (SECURITY §7).
          metadata: { kind, fileObjectId: file.id, clientId: principal.clientId },
        });
        // A contract signed elsewhere downloads under its CURRENT title, never
        // the name of the file someone put in (slice 112c).
        const filename =
          contract.origin === "UPLOADED" ? uploadedContractPdfName(contract.title) : (file.originalFilename ?? `${contract.id}.pdf`);
        return { key: file.r2Key, filename };
      },
      { lockTimeoutMs: PORTAL_LOCK_WAIT_MS },
    );
  let target: Awaited<ReturnType<typeof download>>;
  try {
    target = await retryOnContention(download);
  } catch (e) {
    if (isLockTimeout(e) || isDeadlock(e)) return fail("DOWNLOAD_BUSY", "lock waits spent");
    throw e;
  }
  // Outside the transaction: network I/O never holds a connection open.
  const url = await getStorage().presignGet(target.key, {
    expiresSec: GET_EXPIRES_SEC,
    responseContentDisposition: attachmentDisposition(target.filename),
    responseContentType: "application/pdf",
  });
  return { url, filename: target.filename };
}

/** Passwords one person may try while signing, right or wrong, in an hour… */
export const SIGN_CHECKS_PER_HOUR = 10;
/** …and in a day: an hour's limit alone begins again for ever. */
export const SIGN_CHECKS_PER_DAY = 20;

const HOUR_MS = 60 * 60_000;

/**
 * IS IT THE SIGNER WHO SIGNS? (slice 159; founder decision C121 (c)): their
 * portal password once more. A sign-in lasts for as long as it is used, so a
 * browser somebody left open was enough to put their name under a contract.
 *
 * It answers HOW the signer was confirmed, which the signature keeps
 * (`confirmed_with`: the database takes none without it), or null when they have
 * answered already. A second press is told what stands (`decidePortalContract`),
 * and there is nothing left to ask a password for.
 *
 * ONLY WHERE THERE IS SOMETHING OF THEIRS TO SIGN, proved under the contact
 * first: their own signature, waiting, on a contract that is out and names the
 * address they have. Anybody else is refused before a password is looked at, and
 * nothing of theirs is counted.
 *
 * COUNTED BEFORE IT IS CHECKED, as at the door to the logins: in a transaction of
 * its own, so that tries made at one moment cannot all slip under the limit. The
 * limits are this act's own; whoever has opened their logins often today can still
 * sign. What the two share is the ALARM: five wrong passwords in a day, here and
 * there together, tell the owners and the person (`raiseDoorAlarm`), after the
 * refusal has been written down and never inside it.
 *
 * A check that could not be made says nothing about the password: "try again",
 * with no refusal written and no alarm.
 */
export async function confirmSignerPassword(
  principal: PortalPrincipal,
  contractId: string,
  checkPassword: PasswordCheck,
): Promise<"PASSWORD" | null> {
  if (!contractId) fail("INVALID_INPUT", "contract");

  const waits = await withPortalRead(principal, async (tx) => {
    await authorizePortal(tx, principal, "portal.contract.sign", { kind: "contract", contractId });
    if ((await sentToFormerAddress(tx, principal.tenantId, [contractId])).has(contractId)) {
      return deny("NOT_FOUND", "the contract names an address its signer no longer has");
    }
    const own = await tx.contractSignature.findFirst({
      where: {
        tenantId: principal.tenantId,
        clientId: principal.clientId,
        contractId,
        party: "CLIENT",
        signerContactId: principal.contactId,
      },
      select: { status: true, contract: { select: { origin: true, status: true } } },
    });
    if (!own) return deny("NOT_FOUND", "no signature waits for this contact");
    if (own.status !== "PENDING") return false;
    if (own.contract.origin !== "WRITTEN" || own.contract.status !== "SENT") return deny("NOT_FOUND", "the contract is no longer open");
    return true;
  });
  if (!waits) return null;

  const count = () =>
    withTenant(
      principal.tenantId,
      { type: "system" },
      async (tx) => {
        const now = await lockContactBudget(tx, "portal_sign", principal.contactId);
        const within = (ms: number) =>
          tx.auditEvent.count({
            where: {
              tenantId: principal.tenantId,
              actorType: "CONTACT",
              actorId: principal.contactId,
              action: "contract.signing_started",
              createdAt: { gte: new Date(now.getTime() - ms) },
            },
          });
        if ((await within(HOUR_MS)) >= SIGN_CHECKS_PER_HOUR) return false;
        if ((await within(24 * HOUR_MS)) >= SIGN_CHECKS_PER_DAY) return false;
        await record(tx, {
          action: "contract.signing_started",
          targetType: "Contract",
          targetId: contractId,
          brokeredForContactId: principal.contactId,
          metadata: { clientId: principal.clientId },
        });
        return true;
      },
      { lockTimeoutMs: PORTAL_LOCK_WAIT_MS },
    );
  let counted: boolean;
  try {
    counted = await retryOnContention(count);
  } catch (e) {
    if (isLockTimeout(e) || isDeadlock(e)) return fail("REQUEST_BUSY", "lock waits spent");
    throw e;
  }
  if (!counted) return fail("PASSWORD_LIMITED", "this person's tries are spent");

  // Outside any transaction: it is the sign-in's own check.
  const verdict = await checkPassword();
  if (verdict === "ok") return "PASSWORD";
  if (verdict === "limited") return fail("PASSWORD_LIMITED", "the sign-in's limit");
  if (verdict === "unavailable") return fail("REQUEST_BUSY", "the password could not be checked");
  await withTenant(principal.tenantId, { type: "system" }, (tx) =>
    record(tx, {
      action: "contract.signing_password_refused",
      targetType: "Contract",
      targetId: contractId,
      brokeredForContactId: principal.contactId,
      metadata: { clientId: principal.clientId },
    }),
  );
  await raiseDoorAlarm(principal);
  return fail("PASSWORD_WRONG", "signing");
}

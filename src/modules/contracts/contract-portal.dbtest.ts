import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { withRequestContext } from "@/lib/request-context";
import { DomainError } from "@/lib/domain-error";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
import { CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL } from "@/notify/contract-mail-keys";
import { DOOR_ALARM_CONTACT_MAIL } from "@/notify/door-alarm-mail-keys";
import type { PasswordCheck } from "@/modules/vault";
import { listInbox } from "@/notify/inbox";
import { resolvePortalModuleGates, type PortalPrincipal } from "@/portal";
import { countClientSummary } from "@/portal/weekly-summary";
import { LocalDiskTransport, setStorage } from "@/storage";

import { readClientContracts } from "./client-glance";
import { listContracts, peopleAskedToSign, readContract, startContract, updateContractDraft } from "./drafts";
import { readContractPrint } from "./pdf-store";
import { countPortalContractsToSign, listPortalContracts, portalContractsShown, readPortalContract } from "./portal";
import { decidePortalContract } from "./portal-sign";
import { SIGN_CHECKS_PER_DAY, SIGN_CHECKS_PER_HOUR } from "./portal-writes";
import { sendContract, withdrawContract } from "./send";
import { parseContractDecision } from "./sign-input";

/**
 * THE CLIENT'S SIDE OF A CONTRACT against the real database and the real
 * app_runtime role (Phase 4 slice 112b2; founder decisions C84, C85; migration
 * 20261013090000; the design: docs/research/2026-10-10-slice-112-contracts-
 * design.md §13):
 *   - the agency's signature carries the workspace's CONFIRMED reply address,
 *     else none — never a login email (C85 (e));
 *   - what a contact reads: their own client's sent contracts, main contacts
 *     only, no email, no member id, never a draft;
 *   - signing and declining through the service — a census write under the
 *     signer's own principal: the contract moved, the evidence the REQUEST's,
 *     the audit row the contact's, the sender told, the signed copy drawn and
 *     mailed; once; only by the signer; never on a withdrawn contract;
 *   - the signer's password, asked for once more before they sign (slice 159,
 *     C121 (c)): counted before it is checked, a wrong one written down and
 *     told of like one at their logins, and asked of nobody who has nothing to
 *     sign;
 *   - "waiting for your signature" — the home's count, the weekly summary's —
 *     joins the contract's own SENT status.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
let acme: string;
let beta: string;
let eva: string; // acme, main contact, in the portal — the signer
let ella: string; // acme, main contact, in the portal — a colleague
let carl: string; // acme, collaborator, in the portal
let bo: string; // beta, main contact
let gates: Awaited<ReturnType<typeof resolvePortalModuleGates>>;
const emails: Record<string, string> = {};
const storageDir = mkdtempSync(join(tmpdir(), "fortleva-contract-portal-"));

const ctxOf = (memberId: string) => ({ tenantId: f.tenantId, actor: actorFor(memberId) });
const manager = () => ctxOf(f.seats.manager.memberId);
const principal = (contactId: string, clientId = acme): PortalPrincipal => ({ contactId, tenantId: f.tenantId, clientId, gates });

const outcome = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    if (e instanceof DomainError) return e.code;
    throw e;
  }
};

const doc = (...paras: string[]) => ({
  type: "doc",
  content: paras.map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })),
});

async function sent(title: string, signer = eva): Promise<string> {
  const { id } = await startContract(manager(), { clientId: acme, templateId: null, title, signerContactId: signer });
  const started = await readContract(manager(), id);
  const written = await updateContractDraft(manager(), id, { body: doc("Scope: a website.", "Price: 10 000 SEK.") }, started.updatedAt);
  await sendContract(manager(), id, { seen: written.updatedAt.toISOString(), typedName: "Maja Manager" });
  return id;
}

/** What the sign-in says of the password that was typed. */
const says =
  (verdict: Awaited<ReturnType<PasswordCheck>>): PasswordCheck =>
  async () =>
    verdict;
/** Where nobody is to be asked for one. `outcome` hands this on, so a check made after all fails the test. */
const neverAsked: PasswordCheck = async () => {
  throw new Error("a password was asked for");
};

const sign = (contactId: string, contractId: string, typedName = "Eva Ek", password = says("ok")) =>
  withRequestContext({ requestId: randomUUID(), ip: "198.51.100.9", userAgent: "TestBrowser/1.0" }, () =>
    decidePortalContract(principal(contactId), contractId, parseContractDecision({ decision: "SIGNED", accepted: true, typedName }), password),
  );

const decline = (contactId: string, contractId: string, reason: string | null) =>
  decidePortalContract(principal(contactId), contractId, parseContractDecision({ decision: "DECLINED", reason }), neverAsked);

const agencyEmail = async (contractId: string) =>
  (await f.platform.contractSignature.findFirstOrThrow({ where: { contractId, party: "TENANT" }, select: { signerEmail: true } })).signerEmail;

const setPreference = async (key: string, value: object | null) => {
  await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key } });
  if (value) await f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key, value } });
};

beforeAll(async () => {
  f = await setupTenant("ctrportal");
  setStorage(new LocalDiskTransport(storageDir));
  gates = await resolvePortalModuleGates(f.tenantId);
  const run = randomUUID().slice(0, 8);
  acme = randomUUID();
  beta = randomUUID();
  eva = randomUUID();
  ella = randomUUID();
  carl = randomUUID();
  bo = randomUUID();
  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: "Acme AB", orgNr: "556677-8899", addressLine1: "Storgatan 1", postalCode: "111 22", city: "Stockholm", countryCode: "SE" },
      { id: beta, tenantId: f.tenantId, name: "Beta AB" },
    ],
  });
  const invitedAt = new Date("2026-09-01T09:00:00Z");
  const contact = (id: string, clientId: string, name: string, profile: "CONTACT_PRIMARY" | "CONTACT_COLLABORATOR") => {
    emails[id] = `ctrportal-${name.toLowerCase().replace(/\s+/g, "")}-${run}@test.invalid`;
    return {
      id,
      tenantId: f.tenantId,
      clientId,
      name,
      email: emails[id]!,
      portalProfile: profile,
      portalStatus: "ACTIVE" as const,
      invitedAt,
      emailVerified: true,
    };
  };
  await f.platform.contact.createMany({
    data: [
      contact(eva, acme, "Eva Ek", "CONTACT_PRIMARY"),
      contact(ella, acme, "Ella Eng", "CONTACT_PRIMARY"),
      contact(carl, acme, "Carl", "CONTACT_COLLABORATOR"),
      contact(bo, beta, "Bo", "CONTACT_PRIMARY"),
    ],
  });
  await f.platform.tenant.update({
    where: { id: f.tenantId },
    data: { legalName: "Portal Konsult AB", orgNr: "556016-0680", addressLine1: "Kungsgatan 2", postalCode: "411 19", city: "Göteborg", countryCode: "SE" },
  });
  // The fixture names every seat's user by its email; the agency's signature
  // copies the sender's NAME, which a client reads — so the sender gets a real
  // one, or the "no email in what a client reads" check below would find the
  // fixture's (the code review's high).
  await f.platform.user.update({ where: { id: f.seats.manager.userId }, data: { name: "Maja Manager" } });
}, 180_000);

afterAll(async () => {
  setStorage(null);
  if (!f) return;
  await f.deleteInvoices(); // contracts, their signatures and PDFs too (slice 112)
  await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.client.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantKey.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
}, 180_000);

describe("the agency's signature names the workspace's reply address, never a login (C85 (e))", () => {
  it("NULL with nothing confirmed — an owner present, only a pending address, or an address without its confirmation", async () => {
    // The fixture's workspace has an owner, whose login is `resolveReplyAddress`'s fallback.
    expect(await agencyEmail(await sent("Nothing set"))).toBeNull();
    await setPreference("mail.replyToPending", { email: "pending@sigs.example", requestedAt: new Date().toISOString(), requestedByMemberId: f.seats.owner.memberId });
    expect(await agencyEmail(await sent("Only pending"))).toBeNull();
    await setPreference("mail.replyTo", { email: "unconfirmed@sigs.example", requestedByMemberId: null });
    expect(await agencyEmail(await sent("Not confirmed"))).toBeNull();
    await setPreference("mail.replyToPending", null);
  });

  it("the confirmed address, lower-cased — frozen at sending", async () => {
    await setPreference("mail.replyTo", { email: "Hej@Portal.example", confirmedAt: new Date().toISOString(), requestedByMemberId: null });
    const id = await sent("Confirmed");
    expect(await agencyEmail(id)).toBe("hej@portal.example");
    await setPreference("mail.replyTo", null);
    expect(await agencyEmail(id)).toBe("hej@portal.example");
    // …and the client's row still carries the signer's own.
    const client = await f.platform.contractSignature.findFirstOrThrow({ where: { contractId: id, party: "CLIENT" }, select: { signerEmail: true } });
    expect(client.signerEmail).toBe(emails[eva]);
  });

  it("the send queues the signer's mail, once, in the contract's language, naming nothing but the link", async () => {
    const id = await sent("Mailed");
    const language = (await readContract(manager(), id)).language;
    const mails = await f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId, kind: CONTRACT_SENT_MAIL, params: { equals: { contractId: id } } } });
    expect(mails.map((m) => [m.receiverType, m.receiverId, m.toEmail, m.locale])).toEqual([["CONTACT", eva, emails[eva], language]]);
  });
});

describe("what a client reads", () => {
  it("a main contact reads their client's sent contracts — never a draft, never an email or a member id", async () => {
    const id = await sent("Readable");
    const { id: draft } = await startContract(manager(), { clientId: acme, templateId: null, title: "Still a draft", signerContactId: eva });

    const list = await listPortalContracts(principal(ella));
    expect(list.contracts.some((c) => c.id === id && c.status === "SENT" && !c.waitingForYou)).toBe(true);
    expect(list.contracts.some((c) => c.id === draft)).toBe(false);
    expect((await listPortalContracts(principal(eva))).contracts.find((c) => c.id === id)?.waitingForYou).toBe(true);
    expect(await outcome(readPortalContract(principal(eva), draft))).toBe("NOT_FOUND");

    const detail = await readPortalContract(principal(eva), id);
    expect(detail).toMatchObject({ title: "Readable", status: "SENT", waitingForYou: true, canSign: true, pdfReady: false });
    expect(detail.parties?.agency.name).toBe("Portal Konsult AB");
    expect(detail.signatures.map((s) => [s.party, s.name, s.status])).toEqual([
      ["TENANT", "Maja Manager", "SIGNED"],
      ["CLIENT", "Eva Ek", "PENDING"],
    ]);
    const text = JSON.stringify(detail);
    expect(text).not.toMatch(/@/);
    for (const seat of Object.values(f.seats)) expect(text).not.toContain(seat.memberId);
    // A colleague sees it, and whom it waits for — but may not sign it.
    expect((await readPortalContract(principal(ella), id)).canSign).toBe(false);
    expect(await portalContractsShown(principal(ella))).toBe(true);
  });

  it("a collaborator reads no contract; another client's person reads none of this client's", async () => {
    const id = await sent("Not theirs");
    expect(await outcome(listPortalContracts(principal(carl)))).toBe("FORBIDDEN");
    expect(await portalContractsShown(principal(carl))).toBe(false);
    expect(await outcome(readPortalContract(principal(bo, beta), id))).toBe("NOT_FOUND");
    expect((await listPortalContracts(principal(bo, beta))).contracts).toEqual([]);
    expect(await portalContractsShown(principal(bo, beta))).toBe(false);
  });
});

describe("signing and declining, under the signer's own principal", () => {
  it("SIGNED: the contract moves, the evidence is the request's, the contact's audit row, the sender told, the signed copy drawn and mailed — once", async () => {
    const id = await sent("To sign");
    const first = await sign(eva, id);
    expect([first.status, first.changed]).toEqual(["SIGNED", true]);

    const contract = await f.platform.contract.findFirstOrThrow({ where: { id }, select: { status: true, signedOn: true, signedPdfFileId: true } });
    expect(contract.status).toBe("SIGNED");
    expect(contract.signedOn).not.toBeNull();
    expect(contract.signedPdfFileId).not.toBeNull();
    const row = await f.platform.contractSignature.findFirstOrThrow({
      where: { contractId: id, party: "CLIENT" },
      select: { status: true, typedName: true, ip: true, userAgent: true, evidence: { select: { ip: true, userAgent: true } } },
    });
    expect(row).toEqual({ status: "SIGNED", typedName: "Eva Ek", ip: null, userAgent: null, evidence: { ip: "198.51.100.9", userAgent: "TestBrowser/1.0" } });

    const audits = (await f.audits("contract.signed")).filter((a) => a.targetId === id);
    expect(audits.map((a) => [a.actorType, a.actorId])).toEqual([["CONTACT", eva]]);
    const told = await f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "contract.signed", entityId: id } });
    expect(told.map((n) => [n.receiverId, n.reason])).toEqual([[f.seats.manager.memberId, "REQUESTER"]]);
    const mails = await f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId, kind: CONTRACT_SIGNED_MAIL, params: { equals: { contractId: id } } } });
    expect(mails.map((m) => [m.receiverId, m.toEmail])).toEqual([[eva, emails[eva]]]);

    // The page: signed by both, the copy ready, nothing left to do.
    const detail = await readPortalContract(principal(eva), id);
    expect(detail).toMatchObject({ status: "SIGNED", waitingForYou: false, canSign: false, signedCopyReady: true });
    expect(detail.signatures.map((s) => s.status)).toEqual(["SIGNED", "SIGNED"]);

    // A second press: the decision that stands, nothing asked and nothing written again.
    const again = await sign(eva, id, "Eva Ek", neverAsked);
    expect([again.status, again.changed]).toEqual(["SIGNED", false]);
    expect((await f.audits("contract.signed")).filter((a) => a.targetId === id)).toHaveLength(1);
    expect(await f.platform.notification.count({ where: { tenantId: f.tenantId, kind: "contract.signed", entityId: id } })).toBe(1);

    // The sender's inbox names it, linked to its page.
    const inbox = await listInbox(manager(), { filter: "all" });
    expect(inbox.rows.find((r) => r.kind === "contract.signed" && r.subject?.href === `/contracts/${id}`)?.subject?.title).toBe("To sign · Acme AB");
  });

  it("DECLINED with a reason: the contract moves, the reason reaches the colleague and the agency, no signed-copy mail", async () => {
    const id = await sent("To decline");
    expect((await decline(eva, id, "  Too expensive this year. ")).status).toBe("DECLINED");
    expect((await f.platform.contract.findFirstOrThrow({ where: { id }, select: { status: true } })).status).toBe("DECLINED");
    const seen = await readPortalContract(principal(ella), id);
    expect(seen.signatures.find((s) => s.party === "CLIENT")).toMatchObject({ status: "DECLINED", declineReason: "Too expensive this year." });
    expect((await readContract(manager(), id)).signatures.find((s) => s.party === "CLIENT")?.declineReason).toBe("Too expensive this year.");
    const told = await f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "contract.declined", entityId: id } });
    expect(told.map((n) => n.receiverId)).toEqual([f.seats.manager.memberId]);
    expect(await f.platform.emailOutbox.count({ where: { tenantId: f.tenantId, kind: CONTRACT_SIGNED_MAIL, params: { equals: { contractId: id } } } })).toBe(0);
    const audits = (await f.audits("contract.declined")).filter((a) => a.targetId === id);
    expect(audits.map((a) => [a.actorType, a.actorId])).toEqual([["CONTACT", eva]]);
  });

  it("a sender who has LEFT: the workspace's owners are told instead (C85 (f))", async () => {
    const id = await sent("Sender gone");
    await f.platform.member.update({ where: { id: f.seats.manager.memberId }, data: { status: "SUSPENDED" } });
    try {
      await sign(eva, id);
    } finally {
      await f.platform.member.update({ where: { id: f.seats.manager.memberId }, data: { status: "ACTIVE" } });
    }
    const told = await f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "contract.signed", entityId: id } });
    expect(told.map((n) => [n.receiverId, n.reason])).toEqual([[f.seats.owner.memberId, "OWNER"]]);
  });

  it("only the signer: a colleague and a collaborator are refused, and the contract still waits", async () => {
    const id = await sent("Only Eva");
    expect(await outcome(sign(ella, id, "Ella Eng", neverAsked))).toBe("NOT_FOUND");
    expect(await outcome(sign(carl, id, "Carl", neverAsked))).toBe("FORBIDDEN");
    expect(await outcome(decline(ella, id, null))).toBe("NOT_FOUND");
    expect((await f.platform.contract.findFirstOrThrow({ where: { id }, select: { status: true } })).status).toBe("SENT");
  });

  it("a WITHDRAWN contract cannot be signed, is not waiting, and its pending row reads 'not signed'", async () => {
    const id = await sent("Withdrawn one");
    const before = await countPortalContractsToSign(principal(eva));
    await withdrawContract(manager(), id);
    expect(await countPortalContractsToSign(principal(eva))).toBe(before - 1);
    const detail = await readPortalContract(principal(eva), id);
    expect(detail).toMatchObject({ status: "WITHDRAWN", waitingForYou: false, canSign: false });
    expect(detail.signatures.find((s) => s.party === "CLIENT")?.status).toBe("NOT_SIGNED");
    expect(await outcome(sign(eva, id, "Eva Ek", neverAsked))).toBe("NOT_FOUND");
    // The database's row still says PENDING — which is why every read joins SENT.
    expect((await f.platform.contractSignature.findFirstOrThrow({ where: { contractId: id, party: "CLIENT" }, select: { status: true } })).status).toBe("PENDING");
  });

  it("refuses a signature without the tick or a name, before the database", async () => {
    expect(await outcome(Promise.resolve().then(() => parseContractDecision({ decision: "SIGNED", accepted: false, typedName: "Eva Ek" })))).toBe("INVALID_INPUT");
    expect(await outcome(Promise.resolve().then(() => parseContractDecision({ decision: "SIGNED", accepted: true, typedName: "   " })))).toBe("INVALID_INPUT");
    expect(await outcome(Promise.resolve().then(() => parseContractDecision({ decision: "DECLINED", reason: "x".repeat(1001) })))).toBe("INVALID_INPUT");
    // An id that is not a uuid string — a hand-built request can send an OBJECT,
    // which Prisma would read as a filter over every pending row (both reviews' low).
    const input = parseContractDecision({ decision: "SIGNED", accepted: true, typedName: "Eva Ek" });
    expect(await outcome(decidePortalContract(principal(eva), { not: "" } as unknown as string, input, neverAsked))).toBe("INVALID_INPUT");
    expect(await outcome(decidePortalContract(principal(eva), "", input, neverAsked))).toBe("INVALID_INPUT");
  });
});

describe("a contract is signed from the address it names (slice 144)", () => {
  const putEva = (email: string) => f.platform.contact.updateMany({ where: { tenantId: f.tenantId, id: eva }, data: { email } });
  const flags = async (id: string) => ({
    page: (await readContract(manager(), id)).mustBeSentAgain,
    list: (await listContracts(manager())).rows.find((r) => r.id === id)?.mustBeSentAgain,
    client: (await readPortalContract(principal(ella), id)).mustBeSentAgain,
    theirList: (await listPortalContracts(principal(ella))).contracts.find((c) => c.id === id)?.mustBeSentAgain,
  });
  const all = (is: boolean) => ({ page: is, list: is, client: is, theirList: is });

  it("the signer has another now: nobody can answer it, it waits for nobody, and both sides read why", async () => {
    const id = await sent("Named the old address");
    const hers = await sent("Waits for Ella", ella);
    const waiting = await countPortalContractsToSign(principal(eva));
    expect(waiting).toBeGreaterThan(0);
    await putEva(`now-${emails[eva]}`);
    try {
      expect(await outcome(sign(eva, id, "Eva Ek", neverAsked))).toBe("NOT_FOUND");
      expect(await outcome(decline(eva, id, null))).toBe("NOT_FOUND");
      expect((await f.platform.contract.findFirstOrThrow({ where: { id }, select: { status: true } })).status).toBe("SENT");

      const detail = await readPortalContract(principal(eva), id);
      expect(detail).toMatchObject({ status: "SENT", waitingForYou: false, canSign: false, mustBeSentAgain: true });
      expect(detail.signatures.find((s) => s.party === "CLIENT")?.status).toBe("NOT_SIGNED");
      expect(JSON.stringify(detail)).not.toMatch(/@/);
      expect((await listPortalContracts(principal(eva))).contracts.find((c) => c.id === id)?.waitingForYou).toBe(false);
      // Every one of theirs that was out named the old one.
      expect(await countPortalContractsToSign(principal(eva))).toBe(0);
      expect(await flags(id)).toEqual(all(true));

      expect(await flags(hers)).toEqual(all(false));
      expect((await readPortalContract(principal(ella), hers)).canSign).toBe(true);

      // Sent again it names the new one, and is signed from there.
      const again = await sent("Sent again");
      expect((await sign(eva, again)).status).toBe("SIGNED");
      expect(await flags(again)).toEqual(all(false));
    } finally {
      await putEva(emails[eva]!);
    }
    // The one it names once more: as it was.
    expect(await countPortalContractsToSign(principal(eva))).toBe(waiting);
    expect((await sign(eva, id)).status).toBe("SIGNED");
    await withdrawContract(manager(), hers);
    // Signed, the address may change: what was signed stands.
    await putEva(`now-${emails[eva]}`);
    try {
      expect(await flags(id)).toEqual(all(false));
    } finally {
      await putEva(emails[eva]!);
    }
  });

  it("the client's first page: what is out waits for the client, and for the team once whoever signs it has another address (slice 158)", async () => {
    const id = await sent("On the first page");
    const read = (clientId: string, portalOpen = true) =>
      withTenant(f.tenantId, { type: "member", id: f.seats.manager.memberId }, (tx) => readClientContracts(tx, f.tenantId, clientId, portalOpen));
    const nobody = { count: 0, named: [] };
    const before = await read(acme);
    expect(before.toSign.count).toBeGreaterThan(0);
    expect([before.toSendAgain, before.shutOut]).toEqual([nobody, nobody]);
    // With the workspace's portal closed there is nowhere to sign it.
    expect(await read(acme, false)).toEqual({ toSign: nobody, toSendAgain: nobody, shutOut: nobody });
    // Every one that is out names Eva.
    await putEva(`now-${emails[eva]}`);
    try {
      expect(await read(acme)).toEqual({ toSign: nobody, toSendAgain: before.toSign, shutOut: nobody });
    } finally {
      await putEva(emails[eva]!);
    }
    await withdrawContract(manager(), id);
    expect((await read(acme)).toSign.count).toBe(before.toSign.count - 1);
    expect(await read(beta)).toEqual({ toSign: nobody, toSendAgain: nobody, shutOut: nobody });
  });

  it("…and for the team while whoever signs it is no longer a main contact with access, which its own page and the list say as well (slice 158)", async () => {
    const id = await sent("Named somebody who is out");
    const standing = (data: { portalStatus?: "SUSPENDED" | "REVOKED" | "INVITED"; portalProfile?: "CONTACT_COLLABORATOR" }) =>
      f.platform.contact.updateMany({
        where: { tenantId: f.tenantId, id: eva },
        data: { portalStatus: "ACTIVE", portalProfile: "CONTACT_PRIMARY", ...data },
      });
    const read = () => withTenant(f.tenantId, { type: "member", id: f.seats.manager.memberId }, (tx) => readClientContracts(tx, f.tenantId, acme, true));
    /** Its own page, and its row in the list. */
    const page = async () => [
      (await readContract(manager(), id)).signerShutOut,
      (await listContracts(manager())).rows.find((r) => r.id === id)!.signerShutOut,
    ];
    const [no, yes] = [[false, false], [true, true]];
    const nobody = { count: 0, named: [] };
    const before = await read();
    expect([before.toSign.count > 0, before.shutOut, await page()]).toEqual([true, nobody, no]);
    try {
      for (const data of [{ portalStatus: "SUSPENDED" }, { portalStatus: "REVOKED" }, { portalProfile: "CONTACT_COLLABORATOR" }] as const) {
        await standing(data);
        expect([data, await read(), await page()]).toEqual([data, { toSign: nobody, toSendAgain: nobody, shutOut: before.toSign }, yes]);
      }
      // Asked in again: they sign as soon as they come, and nobody has to do anything here.
      await standing({ portalStatus: "INVITED" });
      expect([await read(), await page()]).toEqual([before, no]);
      // Another address as well: it is sent again to whoever signs it then, and stands in one line, not in two.
      await standing({ portalStatus: "SUSPENDED" });
      await putEva(`now-${emails[eva]}`);
      expect(await read()).toEqual({ toSign: nobody, toSendAgain: before.toSign, shutOut: nobody });
    } finally {
      await standing({});
      await putEva(emails[eva]!);
    }
    await withdrawContract(manager(), id);
    expect(await page()).toEqual(no);
  });

  it("whose signature is waited for, for the Contacts tab: only for who may see contracts", async () => {
    const id = await sent("Out to Eva");
    const employee = f.seats.employee.memberId;
    // Hers was taken back above, and she has no other.
    const asked = await peopleAskedToSign(manager(), acme);
    expect([asked.has(eva), asked.has(ella)]).toEqual([true, false]);
    // One that names a former address waits for nobody, so there is nothing to warn of.
    await putEva(`now-${emails[eva]}`);
    try {
      expect(await peopleAskedToSign(manager(), acme)).toEqual(new Set());
    } finally {
      await putEva(emails[eva]!);
    }
    expect(await peopleAskedToSign(manager(), beta)).toEqual(new Set());
    // Somebody who works for the client, and has no business with its contracts.
    await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId: employee, clientId: acme } });
    try {
      expect(await peopleAskedToSign(ctxOf(employee), acme)).toEqual(new Set());
    } finally {
      await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId: employee } });
    }
    await withdrawContract(manager(), id);
  });
});

describe("waiting for your signature — the home's count and the weekly summary's", () => {
  it("counts the SENT contracts whose pending row is this person's, and nobody else's", async () => {
    const pending = (
      await f.platform.contractSignature.findMany({
        where: { tenantId: f.tenantId, party: "CLIENT", status: "PENDING", signerContactId: eva, contract: { status: "SENT" } },
        select: { id: true },
      })
    ).length;
    expect(pending).toBeGreaterThan(0);
    expect(await countPortalContractsToSign(principal(eva))).toBe(pending);
    expect(await countPortalContractsToSign(principal(ella))).toBe(0);
    const since = new Date(Date.now() - 7 * 24 * 3600_000);
    expect((await countClientSummary(principal(eva), since, new Date()))?.contracts).toBe(pending);
    expect((await countClientSummary(principal(ella), since, new Date()))?.contracts).toBe(0);
    // A collaborator may see no contracts: the area is refused, which counts zero.
    expect((await countClientSummary(principal(carl), since, new Date()))?.contracts).toBe(0);
  });
});

// Last, because what these leave waiting for a signature is counted by some of those above.
describe("a signature asks for the signer's password once more (slice 159; C121 (c))", () => {
  /** Somebody of their own for every case: tries are counted from audit rows, which no test can take away. */
  const someone = async (name: string): Promise<string> => {
    const id = randomUUID();
    await f.platform.contact.create({
      data: {
        id,
        tenantId: f.tenantId,
        clientId: acme,
        name,
        email: `ctrportal-${name.toLowerCase()}-${id.slice(0, 8)}@test.invalid`,
        portalProfile: "CONTACT_PRIMARY",
        portalStatus: "ACTIVE",
        invitedAt: new Date("2026-09-01T09:00:00Z"),
        emailVerified: true,
      },
    });
    return id;
  };
  type Written = "contract.signing_started" | "contract.signing_password_refused" | "portal.logins_password_refused";
  const written = (contactId: string, action: Written) =>
    f.platform.auditEvent.count({ where: { tenantId: f.tenantId, actorType: "CONTACT", actorId: contactId, action } });
  /** `n` such rows of theirs, from `hoursAgo`. */
  const plant = (contactId: string, action: Written, n: number, hoursAgo: number) =>
    f.platform.auditEvent.createMany({
      data: Array.from({ length: n }, () => ({
        tenantId: f.tenantId,
        action,
        actorType: "CONTACT" as const,
        actorId: contactId,
        targetType: "Contact",
        targetId: contactId,
        visibility: "TENANT" as const,
        createdAt: new Date(Date.now() - hoursAgo * 3_600_000),
      })),
    });
  /** Their side of it as stored, and where the contract stands. */
  const state = async (contractId: string) => {
    const { status, typedName, confirmedWith, contract } = await f.platform.contractSignature.findFirstOrThrow({
      where: { contractId, party: "CLIENT" },
      select: { status: true, typedName: true, confirmedWith: true, contract: { select: { status: true } } },
    });
    return [contract.status, status, typedName, confirmedWith];
  };
  const WAITS = ["SENT", "PENDING", null, null];

  it("a wrong one signs nothing and is written down; with the right one, the signature, the signed copy and the agency's page say so", async () => {
    const pia = await someone("Pia");
    const id = await sent("With a password", pia);
    expect(await outcome(sign(pia, id, "Pia", says("wrong")))).toBe("PASSWORD_WRONG");
    expect(await state(id)).toEqual(WAITS);
    const [refused] = (await f.audits("contract.signing_password_refused")).filter((a) => a.targetId === id);
    // Whose it is and which client's: never anything of what was typed.
    expect([refused!.actorType, refused!.actorId, refused!.metadata]).toEqual(["CONTACT", pia, { clientId: acme }]);

    expect((await sign(pia, id, "Pia")).status).toBe("SIGNED");
    expect(await state(id)).toEqual(["SIGNED", "SIGNED", "Pia", "PASSWORD"]);
    expect([await written(pia, "contract.signing_started"), await written(pia, "contract.signing_password_refused")]).toEqual([2, 1]);
    const said = [["TENANT", null], ["CLIENT", "PASSWORD"]];
    expect((await readContract(manager(), id)).signatures.map((s) => [s.party, s.confirmedWith])).toEqual(said);
    const print = await withTenant(f.tenantId, { type: "system" }, (tx) => readContractPrint(tx, f.tenantId, id, "signed"));
    expect(print!.signed!.signatures.map((s) => [s.party, s.confirmedWith])).toEqual(said);
  });

  it("tries are counted before they are made, ten in an hour and twenty in a day, and after that nobody is asked", async () => {
    const tove = await someone("Tove");
    const first = await sent("Tried often", tove);
    await plant(tove, "contract.signing_started", SIGN_CHECKS_PER_HOUR - 1, 0);
    // Three at one moment, and one try left: one of them is made.
    const three = await Promise.all([1, 2, 3].map(() => outcome(sign(tove, first, "Tove", says("wrong")))));
    expect(three.sort()).toEqual(["PASSWORD_LIMITED", "PASSWORD_LIMITED", "PASSWORD_WRONG"]);
    expect(await outcome(sign(tove, first, "Tove", neverAsked))).toBe("PASSWORD_LIMITED");
    expect([await state(first), await written(tove, "contract.signing_started")]).toEqual([WAITS, SIGN_CHECKS_PER_HOUR]);

    // An hour later there are tries again, until the day's are spent as well.
    const tea = await someone("Tea");
    const second = await sent("Tried all day", tea);
    await plant(tea, "contract.signing_started", SIGN_CHECKS_PER_DAY - 1, 2);
    expect(await outcome(sign(tea, second, "Tea", says("wrong")))).toBe("PASSWORD_WRONG");
    expect(await outcome(sign(tea, second, "Tea", neverAsked))).toBe("PASSWORD_LIMITED");

    // Yesterday's count for nothing, and nor do somebody else's today.
    const tina = await someone("Tina");
    const third = await sent("Tried yesterday", tina);
    await plant(tina, "contract.signing_started", SIGN_CHECKS_PER_DAY, 25);
    expect((await sign(tina, third, "Tina")).status).toBe("SIGNED");
  });

  it("a check nobody could make is no wrong password, and the sign-in's own limit is theirs too", async () => {
    const una = await someone("Una");
    const id = await sent("Could not be checked", una);
    expect(await outcome(sign(una, id, "Una", says("unavailable")))).toBe("REQUEST_BUSY");
    expect(await outcome(sign(una, id, "Una", says("limited")))).toBe("PASSWORD_LIMITED");
    expect([await state(id), await written(una, "contract.signing_password_refused")]).toEqual([WAITS, 0]);
  });

  it("declining asks for none, and what is taken back while they type is not signed", async () => {
    const dina = await someone("Dina");
    expect((await decline(dina, await sent("Declined at once", dina), null)).status).toBe("DECLINED");
    expect(await written(dina, "contract.signing_started")).toBe(0);
    const id = await sent("Taken back meanwhile", dina);
    const meanwhile: PasswordCheck = async () => {
      await withdrawContract(manager(), id);
      return "ok";
    };
    expect(await outcome(sign(dina, id, "Dina", meanwhile))).toBe("NOT_FOUND");
    expect(await state(id)).toEqual(["WITHDRAWN", "PENDING", null, null]);
  });

  it("the fifth wrong one in a day, those at their logins among them, tells the owners and the signer", async () => {
    const vera = await someone("Vera");
    const id = await sent("Guessed at", vera);
    const told = () =>
      f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "contact.logins_alarm", entityId: vera }, select: { receiverId: true } });
    await plant(vera, "portal.logins_password_refused", 3, 1);
    expect(await outcome(sign(vera, id, "Vera", says("wrong")))).toBe("PASSWORD_WRONG");
    expect(await told()).toEqual([]);
    expect(await outcome(sign(vera, id, "Vera", says("wrong")))).toBe("PASSWORD_WRONG");
    expect(await told()).toEqual([{ receiverId: f.seats.owner.memberId }]);
    const mails = await f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId, receiverId: vera }, select: { kind: true } });
    expect(mails.map((m) => m.kind).sort()).toEqual([CONTRACT_SENT_MAIL, DOOR_ALARM_CONTACT_MAIL].sort());
    // It says that somebody tries, and shuts nobody out: whoever knows the password signs.
    expect((await sign(vera, id, "Vera")).status).toBe("SIGNED");
  });
});

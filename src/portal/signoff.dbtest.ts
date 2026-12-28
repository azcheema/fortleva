import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { listPortalDocuments, listPortalPendingDeliverables } from "@/documents/portal";
import { decidePortalDeliverable } from "@/documents/portal-signoff";
import {
  addVersion,
  commitUpload,
  createUpload,
  listDocuments,
  requestDocumentSignoff,
  withdrawDocumentSignoff,
  type AskedAsSeen,
  type DocumentCtx,
} from "@/documents/service";
import { DomainError } from "@/lib/domain-error";
import { setupTenant, whileHeld } from "@/members/dbtest-fixture";
import { listPortalTimeline, type PortalTimelineEntry } from "@/modules/work";
import { resolvePortalModuleGates, type PortalPrincipal } from "@/portal";
import { parseSignoffInput, type SignoffDecision } from "@/portal/signoff";
import { listPortalPendingVersions } from "@/projects/portal";
import { decidePortalVersion } from "@/projects/portal-signoff";
import {
  createVersion,
  readProjectAsk,
  requestVersionSignoff,
  shipVersion,
  updateVersion,
  withdrawVersionSignoff,
  type VersionSeen,
} from "@/projects/versions";
import { LocalDiskTransport, setStorage } from "@/storage";

/**
 * VERSION SIGN-OFF AGAINST THE REAL SCHEMA (Phase 3, decision #7
 * v1-lite; migration 20260927120000): the member's ask, the client's
 * answer written UNDER THE CONTACT PRINCIPAL through the census, and
 * what every projection then says.
 *
 * WHAT ONLY A DATABASE CAN SAY, and why this file exists beside
 * `census.dbtest.ts` (which pins the SHAPE of the carve-out): that a
 * contact's decision really lands under RLS — that every write outside
 * the carve-out is REFUSED, measured with raw updates under a real
 * contact transaction (the assertions accept any of the three layers'
 * refusals — the policy, the column trigger, the transition trigger —
 * because which fires first is Postgres's order, not a contract; what
 * is measured is that none lets the write through), and that the one
 * admitted write works; that the audit row is the CONTACT's, inside that
 * transaction; that the agency's inbox row exists afterwards; that a
 * second decision on a decided row changes nothing and audits nothing;
 * that every projection carries the ask and the answer with the
 * reader's own `canDecide` and never another client's words; and, since
 * slice 152 (20261228120000), that a draft is the client's to see from the
 * ask until it is taken back, that it is asked about in the words the asker
 * read, that these stand while the client reads them, and that an answer
 * reaches the ask it was given to and no other.
 *
 * THE SENTINEL WALK, as in every portal suite: Beta's open ask carries
 * a title and a name that exist nowhere else, and the serialised output
 * of every read Carol makes is searched for them.
 *
 * Tenant slug prefix `psign-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

const run = randomUUID().slice(0, 8);

let f: Awaited<ReturnType<typeof setupTenant>>;
let gates: Awaited<ReturnType<typeof resolvePortalModuleGates>>;
let storage: LocalDiskTransport;
const storageDir = mkdtempSync(join(tmpdir(), "fortleva-psign-"));

let acme: string;
let beta: string;
let pOn: string;
let pOff: string;
let pArchived: string;
let pBeta: string;
let carol: string;
let dan: string;
let bo: string;
let sue: string;

/** Shipped and ASKED on the reachable project — the one Carol approves. */
let askedId: string;
/** Shipped and asked — the raw-SQL positive control decides this one. */
let rawAskedId: string;
/** Shipped and asked — stays PENDING to the end, for the pending lists. */
let stillAskedId: string;
/** Shipped, never asked. */
let unaskedId: string;
/** A draft. */
let draftId: string;
/** Open asks the gate must keep out of reach (planted). */
let offAskedId: string;
let archivedAskedId: string;
let betaAskedId: string;
/** The shared deliverable Carol asks for changes on. */
let deliverableId: string;
/** A deliverable shared with the company itself, asked. */
let companyDeliverableId: string;
/** A shared GENERAL file, an INTERNAL deliverable — never askable. */
let generalId: string;
let internalDeliverableId: string;
/** Beta's asked deliverable. */
let betaDeliverableId: string;

const SHOWN = {
  asked: `1.${run.slice(0, 3)}`,
  rawAsked: `2.${run.slice(0, 3)}`,
  stillAsked: `3.${run.slice(0, 3)}`,
  unasked: `4.${run.slice(0, 3)}`,
  deliverable: `design-${run}.txt`,
  companyDeliverable: `brand-${run}.txt`,
  note: `Please make the logo bigger ${run}`,
} as const;

const S = {
  betaVersion: `SENTINELBETAVERSION-${run}`,
  betaDeliverable: `SENTINELBETADELIVERABLE-${run}.txt`,
  betaNote: `SENTINELBETANOTE-${run}`,
  offVersion: `SENTINELOFFVERSION-${run}`,
  archivedVersion: `SENTINELARCHIVEDVERSION-${run}`,
  internalDeliverable: `SENTINELINTERNALDELIVERABLE-${run}.txt`,
} as const;

const ctxOf = (seat: "owner" | "employee"): DocumentCtx => ({ tenantId: f.tenantId, actor: f.seats[seat].actor });

const principal = (contactId: string, clientId = acme): PortalPrincipal => ({
  contactId,
  tenantId: f.tenantId,
  clientId,
  gates,
});

const sha = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

const keyOf = (url: string): string =>
  new URL(url).pathname.replace(/^\/api\/dev-storage\//, "").split("/").map(decodeURIComponent).join("/");

const putBytes = async (uploadUrl: string, headers: Record<string, string>, body: Uint8Array) => {
  const res = await storage.handlePut(
    new Request(uploadUrl, { method: "PUT", headers, body: Buffer.from(body) }),
    keyOf(uploadUrl),
  );
  expect(res.status).toBe(200);
};

/** A document through the real service: presign → PUT → commit. */
const upload = async (
  name: string,
  visibility: "INTERNAL" | "CLIENT_VISIBLE",
  scope: { clientId?: string; projectId?: string },
  kind: "GENERAL" | "DELIVERABLE",
): Promise<string> => {
  const body = new TextEncoder().encode(`${name}\n`);
  const presigned = await createUpload(ctxOf("owner"), {
    name,
    contentType: "text/plain",
    sizeBytes: body.byteLength,
    sha256: sha(body),
    ...scope,
    visibility,
  });
  await putBytes(presigned.uploadUrl, { ...presigned.headers }, body);
  const { documentId } = await commitUpload(ctxOf("owner"), {
    fileObjectId: presigned.fileObjectId,
    ...scope,
    visibility,
    kind,
  });
  return documentId;
};

const version = async (documentId: string, scope: { clientId?: string; projectId?: string }, text: string) => {
  const body = new TextEncoder().encode(text);
  const presigned = await createUpload(ctxOf("owner"), {
    name: `v-${run}.txt`,
    contentType: "text/plain",
    sizeBytes: body.byteLength,
    sha256: sha(body),
    ...scope,
  });
  await putBytes(presigned.uploadUrl, { ...presigned.headers }, body);
  const { visibility, latestVersion } = (await listDocuments(ctxOf("owner"))).find((d) => d.id === documentId)!;
  return addVersion(ctxOf("owner"), {
    documentId,
    fileObjectId: presigned.fileObjectId,
    seen: { visibility, version: latestVersion },
  });
};

const authzReason = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
};

/** What a member reads on the page now: what the version says, and which answer of the client's it shows. */
const seenOf = async (id: string): Promise<VersionSeen> => {
  const { approvalDecidedAt: answeredAt, ...words } = await f.platform.projectVersion.findFirstOrThrow({
    where: { id },
    select: { version: true, title: true, releaseNotes: true, approvalDecidedAt: true },
  });
  return { ...words, answeredAt };
};
/** Asked as the dialog does: with what stands there, but for what the test says was read instead. */
const putToClient = async (id: string, link?: string, read: Partial<VersionSeen> = {}) =>
  requestVersionSignoff(ctxOf("owner"), id, { seen: { ...(await seenOf(id)), ...read }, link });
/** Launched the same way. */
const launch = async (id: string, read: Partial<VersionSeen> = {}) =>
  shipVersion(ctxOf("owner"), id, { seen: { ...(await seenOf(id)), ...read } });

/** Asked about a file as its row does: with what stands there, but for what the test says was read instead. */
const askAboutFile = async (id: string, read: Partial<AskedAsSeen> = {}) => {
  const now = (await listDocuments(ctxOf("owner"))).find((d) => d.id === id)!;
  return requestDocumentSignoff(ctxOf("owner"), id, { version: now.latestVersion, answeredAt: now.approvalDecidedAt, ...read });
};

/** The ask as the page in front of the reader has it: every answer names it. */
const askOf = async (table: "projectVersion" | "document", id: string): Promise<Date> => {
  const at = { where: { id }, select: { approvalRequestedAt: true } } as const;
  const row = table === "document" ? await f.platform.document.findFirst(at) : await f.platform.projectVersion.findFirst(at);
  return row?.approvalRequestedAt ?? new Date("2026-06-02T10:00:00Z");
};
const answerVersion = async (who: PortalPrincipal, id: string, decision: SignoffDecision, note: string | null = null) =>
  decidePortalVersion(who, id, { decision, note, askedAt: await askOf("projectVersion", id) });
const answerDeliverable = async (who: PortalPrincipal, id: string, decision: SignoffDecision, note: string | null = null) =>
  decidePortalDeliverable(who, id, { decision, note, askedAt: await askOf("document", id) });

const domainCode = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
};

const expectNoSentinel = (value: unknown) => {
  const json = JSON.stringify(value);
  for (const [name, sentinel] of Object.entries(S)) {
    expect(json, `sentinel ${name} leaked`).not.toContain(sentinel);
  }
};

/** A raw write under Carol's OWN principal — the census, measured. */
const asCarol = <T,>(fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>) =>
  withTenant(f.tenantId, { type: "contact", id: carol, clientId: acme }, fn);

const auditRows = (action: string, targetId: string) =>
  f.platform.auditEvent.findMany({
    where: { tenantId: f.tenantId, action, targetId },
    select: { actorType: true, actorId: true, metadata: true, visibility: true },
  });

const inboxRows = (entityId: string) =>
  f.platform.notification.findMany({
    where: { tenantId: f.tenantId, kind: "approval.decided", entityId },
    select: { receiverId: true, reason: true, params: true, entityType: true },
  });

beforeAll(async () => {
  storage = new LocalDiskTransport(storageDir);
  setStorage(storage);
  f = await setupTenant("psign");
  gates = await resolvePortalModuleGates(f.tenantId);
  acme = randomUUID();
  beta = randomUUID();
  pOn = randomUUID();
  pOff = randomUUID();
  pArchived = randomUUID();
  pBeta = randomUUID();
  carol = randomUUID();
  dan = randomUUID();
  bo = randomUUID();
  sue = randomUUID();
  const up = run.slice(0, 3).toUpperCase();

  await f.platform.client.createMany({
    data: [
      { id: acme, tenantId: f.tenantId, name: `Acme ${run}` },
      { id: beta, tenantId: f.tenantId, name: `Beta ${run}` },
    ],
  });
  await f.platform.project.createMany({
    data: [
      { id: pOn, tenantId: f.tenantId, clientId: acme, key: `PSG${up}`, name: `Site ${run}`, portalEnabled: true },
      { id: pOff, tenantId: f.tenantId, clientId: acme, key: `PSO${up}`, name: `Off ${run}`, portalEnabled: false },
      {
        id: pArchived,
        tenantId: f.tenantId,
        clientId: acme,
        key: `PSA${up}`,
        name: `Archived ${run}`,
        portalEnabled: true,
        status: "ARCHIVED",
        archivedAt: new Date("2026-01-01T00:00:00Z"),
      },
      { id: pBeta, tenantId: f.tenantId, clientId: beta, key: `PSB${up}`, name: `Beta site ${run}`, portalEnabled: true },
    ],
  });
  // The employee is on the project, so a decision has somebody to tell.
  await f.platform.memberProject.create({
    data: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, projectId: pOn },
  });
  const invitedAt = new Date("2026-09-01T09:00:00Z");
  await f.platform.contact.createMany({
    data: [
      { id: carol, tenantId: f.tenantId, clientId: acme, name: "Carol", email: `psign-carol-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: dan, tenantId: f.tenantId, clientId: acme, name: "Dan", email: `psign-dan-${run}@test.invalid`, portalProfile: "CONTACT_COLLABORATOR", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: bo, tenantId: f.tenantId, clientId: beta, name: "Bo", email: `psign-bo-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "ACTIVE", invitedAt, emailVerified: true },
      { id: sue, tenantId: f.tenantId, clientId: acme, name: "Sue", email: `psign-sue-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "SUSPENDED", invitedAt, emailVerified: true },
    ],
  });

  // ── Versions, through the real services ────────────────────────────
  const owner = ctxOf("owner");
  const ship = async (projectId: string, label: string, title?: string) => {
    const { id } = await createVersion(owner, { projectId, version: label, title: title ?? null });
    await launch(id);
    return id;
  };
  askedId = await ship(pOn, SHOWN.asked, "Go live");
  await putToClient(askedId);
  rawAskedId = await ship(pOn, SHOWN.rawAsked);
  await putToClient(rawAskedId);
  stillAskedId = await ship(pOn, SHOWN.stillAsked);
  await putToClient(stillAskedId);
  unaskedId = await ship(pOn, SHOWN.unasked);
  draftId = (await createVersion(owner, { projectId: pOn, version: `9.${run.slice(0, 3)}` })).id;

  // Open asks the gate must keep out of reach. Planted directly, because
  // the service refuses each of these shapes on purpose.
  const planted = async (projectId: string, clientId: string, title: string) => {
    const id = randomUUID();
    await f.platform.projectVersion.create({
      data: {
        id,
        tenantId: f.tenantId,
        clientId,
        projectId,
        version: `p.${id.slice(0, 4)}`,
        title,
        status: "SHIPPED",
        shippedAt: new Date("2026-06-01T10:00:00Z"),
        approvalStatus: "PENDING",
        approvalRequestedAt: new Date("2026-06-02T10:00:00Z"),
      },
    });
    return id;
  };
  offAskedId = await planted(pOff, acme, S.offVersion);
  archivedAskedId = await planted(pArchived, acme, S.archivedVersion);
  betaAskedId = await planted(pBeta, beta, S.betaVersion);

  // ── Documents, through the real upload path ────────────────────────
  deliverableId = await upload(SHOWN.deliverable, "CLIENT_VISIBLE", { projectId: pOn }, "DELIVERABLE");
  await askAboutFile(deliverableId);
  companyDeliverableId = await upload(SHOWN.companyDeliverable, "CLIENT_VISIBLE", { clientId: acme }, "DELIVERABLE");
  await askAboutFile(companyDeliverableId);
  generalId = await upload(`notes-${run}.txt`, "CLIENT_VISIBLE", { projectId: pOn }, "GENERAL");
  internalDeliverableId = await upload(S.internalDeliverable, "INTERNAL", { projectId: pOn }, "DELIVERABLE");
  betaDeliverableId = await upload(S.betaDeliverable, "CLIENT_VISIBLE", { projectId: pBeta }, "DELIVERABLE");
  await askAboutFile(betaDeliverableId);
  // Bo answers his own ask with words that exist nowhere else.
  await answerDeliverable(principal(bo, beta), betaDeliverableId, "CHANGES_REQUESTED", S.betaNote);
}, 180_000);

afterAll(async () => {
  if (!f) return;
  await f.platform.$executeRaw`DELETE FROM search_index WHERE tenant_id = ${f.tenantId}`;
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.fileVersion.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.document.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.fileObject.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.projectVersion.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.memberProject.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.project.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.client.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
  setStorage(null);
  rmSync(storageDir, { recursive: true, force: true });
}, 60_000);

describe("the member's ask", () => {
  it("refuses what the client could not see, an open ask, and a standing approval", async () => {
    const owner = ctxOf("owner");
    const offShipped = (await createVersion(owner, { projectId: pOff, version: `o.${run.slice(0, 3)}` })).id;
    expect(await domainCode(putToClient(offShipped))).toBe("SIGNOFF_NOT_SHAREABLE");
    await launch(offShipped);
    expect(await domainCode(putToClient(offShipped))).toBe("SIGNOFF_NOT_SHAREABLE");
    expect(await domainCode(putToClient(askedId))).toBe("SIGNOFF_ALREADY_REQUESTED");

    expect(await domainCode(askAboutFile(generalId))).toBe("SIGNOFF_NOT_SHAREABLE");
    expect(await domainCode(askAboutFile(internalDeliverableId))).toBe("SIGNOFF_NOT_SHAREABLE");
    expect(await domainCode(askAboutFile(deliverableId))).toBe("SIGNOFF_ALREADY_REQUESTED");
  });

  it("stamps the ask with the newest committed version, and audits it", async () => {
    const doc = await f.platform.document.findFirstOrThrow({ where: { id: deliverableId } });
    expect(doc.approvalStatus).toBe("PENDING");
    expect(doc.approvalVersionNumber).toBe(1);
    expect(doc.approvalRequestedAt).not.toBeNull();
    const rows = await auditRows("document.approval_requested", deliverableId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "MEMBER", metadata: { versionNumber: 1, previous: "NOT_REQUESTED" } });
    expect(await auditRows("project_version.approval_requested", askedId)).toHaveLength(1);
  });
});

describe("what the projections say before any decision", () => {
  it("the rail carries the ask on the version, with the reader's own canDecide", async () => {
    const primary = await listPortalTimeline(principal(carol), { projectId: pOn });
    const asked = primary.entries.find((e) => e.kind === "version_shipped" && e.id === askedId);
    expect(asked).toMatchObject({
      approval: {
        status: "PENDING",
        askedAt: await askOf("projectVersion", askedId),
        decidedAt: null,
        note: null,
        canDecide: true,
        link: null,
      },
    });
    const unasked = primary.entries.find((e) => e.kind === "version_shipped" && e.id === unaskedId);
    expect(unasked).toMatchObject({ approval: { status: "NOT_REQUESTED", canDecide: false } });
    expect(Object.keys(asked!).sort()).toEqual(["approval", "at", "id", "kind", "releaseNotes", "title", "version"]);
    expect(Object.keys((asked as { approval: object }).approval).sort()).toEqual([
      "askedAt",
      "canDecide",
      "decidedAt",
      "link",
      "note",
      "status",
    ]);
    // No decision yet: no decision entry.
    expect(primary.entries.some((e) => e.kind === "approval_decided")).toBe(false);
    expectNoSentinel(primary);

    // A collaborator reads the same ask and is offered nothing.
    const collaborator = await listPortalTimeline(principal(dan), { projectId: pOn });
    const askedForDan = collaborator.entries.find((e) => e.kind === "version_shipped" && e.id === askedId);
    expect(askedForDan).toMatchObject({ approval: { status: "PENDING", canDecide: false } });
  });

  it("the files list carries the ask on the deliverable and nothing on other kinds", async () => {
    const { documents } = await listPortalDocuments(principal(carol));
    const deliverable = documents.find((d) => d.id === deliverableId)!;
    expect(deliverable.approval).toEqual({
      status: "PENDING",
      askedAt: await askOf("document", deliverableId),
      decidedAt: null,
      note: null,
      versionNumber: 1,
      canDecide: true,
    });
    expect(documents.find((d) => d.id === generalId)!.approval).toBeNull();
    expect(Object.keys(deliverable).sort()).toEqual(["approval", "cameAt", "id", "kind", "name", "project", "sentBy", "version"]);
    expectNoSentinel(documents);
    const forDan = await listPortalDocuments(principal(dan));
    expect(forDan.documents.find((d) => d.id === deliverableId)!.approval).toMatchObject({ canDecide: false });
  });

  it("the pending lists are the reader's own open asks, oldest first — and empty for a collaborator", async () => {
    const versions = await listPortalPendingVersions(principal(carol));
    expect(versions.map((v) => v.id)).toEqual([askedId, rawAskedId, stillAskedId]);
    expect(versions[0]).toMatchObject({ kind: "version", version: SHOWN.asked, title: "Go live", project: { id: pOn } });
    const deliverables = await listPortalPendingDeliverables(principal(carol));
    expect(deliverables.map((d) => d.id)).toEqual([deliverableId, companyDeliverableId]);
    expect(deliverables[1]).toMatchObject({ kind: "deliverable", name: SHOWN.companyDeliverable, versionNumber: 1, project: null });
    expectNoSentinel(versions);
    expectNoSentinel(deliverables);
    expect(await listPortalPendingVersions(principal(dan))).toEqual([]);
    expect(await listPortalPendingDeliverables(principal(dan))).toEqual([]);
    // Bo's are Bo's: Beta's ask and no Acme's.
    const bos = await listPortalPendingVersions(principal(bo, beta));
    expect(bos.map((v) => v.id)).toEqual([betaAskedId]);
  });
});

describe("the client's answer", () => {
  it("refuses a decision that says nothing, an unknown decision, an over-long note, and one that names no ask", () => {
    const askedAt = "2026-06-02T10:00:00.000Z";
    expect(() => parseSignoffInput({ decision: "CHANGES_REQUESTED", note: "  ", askedAt })).toThrow(DomainError);
    expect(() => parseSignoffInput({ decision: "MAYBE", note: null, askedAt })).toThrow(DomainError);
    expect(() => parseSignoffInput({ decision: "APPROVED", note: "x".repeat(2001), askedAt })).toThrow(DomainError);
    for (const none of [null, "", "yesterday", 1_780_000_000_000]) {
      expect(() => parseSignoffInput({ decision: "APPROVED", note: null, askedAt: none })).toThrow(DomainError);
    }
    expect(parseSignoffInput({ decision: "APPROVED", note: "  ", askedAt })).toEqual({
      decision: "APPROVED",
      note: null,
      askedAt: new Date(askedAt),
    });
  });

  it("is refused to a collaborator, a suspended contact, and anyone outside the row's gate", async () => {
    expect(await authzReason(answerVersion(principal(dan), askedId, "APPROVED"))).toBe("FORBIDDEN");
    expect(await authzReason(answerDeliverable(principal(dan), deliverableId, "APPROVED"))).toBe("FORBIDDEN");
    expect(await authzReason(answerVersion(principal(sue), askedId, "APPROVED"))).toBe("FORBIDDEN");
    // Another client's contact: Acme's version does not exist for Bo.
    expect(await authzReason(answerVersion(principal(bo, beta), askedId, "APPROVED"))).toBe("NOT_FOUND");
    // Carol cannot reach Beta's, a switched-off project's, an archived project's, a draft, or an unasked version.
    for (const id of [betaAskedId, offAskedId, archivedAskedId, draftId, unaskedId]) {
      expect(await authzReason(answerVersion(principal(carol), id, "APPROVED")), id).toBe("NOT_FOUND");
    }
    for (const id of [betaDeliverableId, internalDeliverableId, generalId]) {
      expect(await authzReason(answerDeliverable(principal(carol), id, "APPROVED")), id).toBe("NOT_FOUND");
    }
    // …nor answer an ask she has not read: the row is hers, the moment is another.
    const another = { decision: "APPROVED" as const, note: null, askedAt: new Date("2026-06-02T10:00:00Z") };
    expect(await authzReason(decidePortalVersion(principal(carol), askedId, another))).toBe("NOT_FOUND");
    expect(await authzReason(decidePortalDeliverable(principal(carol), deliverableId, another))).toBe("NOT_FOUND");
    // Nothing was written by any of those.
    for (const id of [askedId, betaAskedId, offAskedId, archivedAskedId, unaskedId]) {
      const row = await f.platform.projectVersion.findFirstOrThrow({ where: { id } });
      expect(row.approvalDecidedAt).toBeNull();
    }
  });

  it("the census, measured raw: only the four columns, only by the principal, only on a PENDING row", async () => {
    // Any other column: refused by the column trigger before RLS gets a turn.
    await expect(
      asCarol((tx) => tx.projectVersion.updateMany({ where: { id: rawAskedId }, data: { title: "Owned" } })),
    ).rejects.toThrow(/PORTAL_COLUMNS|row-level security/);
    // A decision naming somebody else: refused by the transition trigger and the policy.
    await expect(
      asCarol((tx) =>
        tx.projectVersion.updateMany({
          where: { id: rawAskedId },
          data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: dan },
        }),
      ),
    ).rejects.toThrow(/PORTAL_APPROVAL|row-level security/);
    // A decision on a row nobody asked about.
    await expect(
      asCarol((tx) =>
        tx.projectVersion.updateMany({
          where: { id: unaskedId },
          data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol },
        }),
      ),
    ).rejects.toThrow(/PORTAL_APPROVAL|row-level security|check constraint/);
    // Back to PENDING is not a decision either.
    await expect(
      asCarol((tx) =>
        tx.projectVersion.updateMany({
          where: { id: rawAskedId },
          data: { approvalStatus: "NOT_REQUESTED" },
        }),
      ),
    ).rejects.toThrow(/PORTAL_APPROVAL|row-level security|check constraint/);
    // Rows the gate hides simply do not match: zero rows, no error.
    for (const id of [betaAskedId, offAskedId]) {
      const { count } = await asCarol((tx) =>
        tx.projectVersion.updateMany({
          where: { id },
          data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol },
        }),
      );
      expect(count, id).toBe(0);
    }
    // AN ARCHIVED PROJECT'S ROW IS NOT HIDDEN BY THE POLICY — measured,
    // and pinned rather than wished away. No portal policy carries an
    // archive term (`listPortalTasks` documents the gap at length): the
    // archive is every projection's own `where`, and this slice's
    // writer restates it too, which is why the service answered
    // NOT_FOUND above. What the DATABASE guarantees for a census write
    // is exactly what `portal_gate` says — the contact's own client, a row
    // launched or put to them, the portal switch — and this row satisfies all three.
    // A decision left on an archived project is the contact's own
    // client's row and reaches no surface (the rail of an archived
    // project is empty); it is recorded here so the boundary is read
    // off the test and not assumed wider than it is.
    expect(
      (
        await asCarol((tx) =>
          tx.projectVersion.updateMany({
            where: { id: archivedAskedId },
            data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol },
          }),
        )
      ).count,
    ).toBe(1);
    // POSITIVE CONTROL: the one write the census admits works, raw.
    const { count } = await asCarol((tx) =>
      tx.projectVersion.updateMany({
        where: { id: rawAskedId },
        data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol },
      }),
    );
    expect(count).toBe(1);
    // …and a document's, the same three refusals and the same control.
    await expect(
      asCarol((tx) => tx.document.updateMany({ where: { id: deliverableId }, data: { name: "owned.txt" } })),
    ).rejects.toThrow(/PORTAL_COLUMNS|row-level security/);
    await expect(
      asCarol((tx) =>
        tx.document.updateMany({
          where: { id: deliverableId },
          data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol, approvalVersionNumber: 7 },
        }),
      ),
    ).rejects.toThrow(/PORTAL_COLUMNS|row-level security/);
    expect(
      (
        await asCarol((tx) =>
          tx.document.updateMany({
            where: { id: internalDeliverableId },
            data: { approvalStatus: "APPROVED", approvalDecidedAt: new Date(), approvalByContactId: carol },
          }),
        )
      ).count,
    ).toBe(0);
  });

  it("approves a version: the row, the CONTACT's audit row in the same transaction, the agency's inbox row", async () => {
    const out = await answerVersion(principal(carol), askedId, "APPROVED");
    expect(out).toMatchObject({ status: "APPROVED", note: null, changed: true });
    expect(out.decidedAt).toBeInstanceOf(Date);
    const row = await f.platform.projectVersion.findFirstOrThrow({ where: { id: askedId } });
    expect(row).toMatchObject({ approvalStatus: "APPROVED", approvalByContactId: carol, approvalNote: null });
    expect(row.approvalDecidedAt?.getTime()).toBe(out.decidedAt.getTime());
    // The ask it answered is kept.
    expect(row.approvalRequestedAt).not.toBeNull();

    const audits = await auditRows("project_version.approved", askedId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "CONTACT",
      actorId: carol,
      visibility: "TENANT",
      metadata: { projectId: pOn, clientId: acme, version: SHOWN.asked },
    });
    expect(await auditRows("project_version.changes_requested", askedId)).toHaveLength(0);

    const inbox = await inboxRows(askedId);
    expect(inbox.map((n) => n.receiverId)).toEqual([f.seats.employee.memberId]);
    expect(inbox[0]).toMatchObject({
      entityType: "ProjectVersion",
      params: { subject: "version", decision: "APPROVED", projectKey: `PSG${run.slice(0, 3).toUpperCase()}` },
    });
  });

  it("a second decision on a decided row changes nothing, audits nothing, tells nobody", async () => {
    const again = await answerVersion(principal(carol), askedId, "CHANGES_REQUESTED", "too late");
    expect(again).toMatchObject({ status: "APPROVED", note: null, changed: false });
    expect(await auditRows("project_version.changes_requested", askedId)).toHaveLength(0);
    expect(await auditRows("project_version.approved", askedId)).toHaveLength(1);
    expect(await inboxRows(askedId)).toHaveLength(1);
    const row = await f.platform.projectVersion.findFirstOrThrow({ where: { id: askedId } });
    expect(row.approvalNote).toBeNull();
  });

  it("asks for changes on a deliverable, with the note, pinned to the version the ask was about", async () => {
    const out = await answerDeliverable(principal(carol), deliverableId, "CHANGES_REQUESTED", SHOWN.note);
    expect(out).toMatchObject({ status: "CHANGES_REQUESTED", note: SHOWN.note, changed: true });
    const row = await f.platform.document.findFirstOrThrow({ where: { id: deliverableId } });
    expect(row).toMatchObject({
      approvalStatus: "CHANGES_REQUESTED",
      approvalByContactId: carol,
      approvalNote: SHOWN.note,
      approvalVersionNumber: 1,
    });
    const audits = await auditRows("document.approval_decided", deliverableId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorType: "CONTACT",
      actorId: carol,
      metadata: { clientId: acme, projectId: pOn, decision: "CHANGES_REQUESTED", versionNumber: 1 },
    });
    // The note never travels in the audit row or the inbox row.
    expect(JSON.stringify(audits)).not.toContain(SHOWN.note);
    const inbox = await inboxRows(deliverableId);
    expect(inbox.map((n) => n.receiverId)).toEqual([f.seats.employee.memberId]);
    expect(JSON.stringify(inbox)).not.toContain(SHOWN.note);
    expect(inbox[0]).toMatchObject({ entityType: "Document", params: { subject: "deliverable", decision: "CHANGES_REQUESTED" } });
  });
});

describe("what the projections say after the decisions", () => {
  it("the rail carries the decisions as events, dated by the decision, with the client's words", async () => {
    const { entries } = await listPortalTimeline(principal(carol), { projectId: pOn });
    const decided = entries.filter((e): e is Extract<PortalTimelineEntry, { kind: "approval_decided" }> => e.kind === "approval_decided");
    // Carol's version, Carol's deliverable, and the raw positive control.
    expect(decided.map((d) => d.id).sort()).toEqual([askedId, deliverableId, rawAskedId].sort());
    const v = decided.find((d) => d.id === askedId)!;
    expect(v).toMatchObject({ subject: "version", label: SHOWN.asked, outcome: "APPROVED", note: null, versionNumber: null });
    const d = decided.find((e) => e.id === deliverableId)!;
    expect(d).toMatchObject({
      subject: "deliverable",
      label: SHOWN.deliverable,
      outcome: "CHANGES_REQUESTED",
      note: SHOWN.note,
      versionNumber: 1,
    });
    expect(Object.keys(d).sort()).toEqual(["at", "id", "kind", "label", "note", "outcome", "subject", "versionNumber"]);
    // The version's own entry now says so too, and offers nothing.
    const asked = entries.find((e) => e.kind === "version_shipped" && e.id === askedId);
    expect(asked).toMatchObject({ approval: { status: "APPROVED", canDecide: false } });
    // Still open: still offered.
    const still = entries.find((e) => e.kind === "version_shipped" && e.id === stillAskedId);
    expect(still).toMatchObject({ approval: { status: "PENDING", canDecide: true } });
    // Newest first still holds across the merged kinds.
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i - 1]!.at.getTime()).toBeGreaterThanOrEqual(entries[i]!.at.getTime());
    }
    expectNoSentinel(entries);
    // A collaborator reads the same decisions — the note is the client's, not one contact's.
    const forDan = await listPortalTimeline(principal(dan), { projectId: pOn });
    expect(forDan.entries.filter((e) => e.kind === "approval_decided").map((e) => e.id).sort()).toEqual(
      decided.map((e) => e.id).sort(),
    );
    expect(JSON.stringify(forDan)).toContain(SHOWN.note);
  });

  it("the pending lists shrink to what is still open", async () => {
    expect((await listPortalPendingVersions(principal(carol))).map((v) => v.id)).toEqual([stillAskedId]);
    expect((await listPortalPendingDeliverables(principal(carol))).map((d) => d.id)).toEqual([companyDeliverableId]);
  });

  it("Beta's decision and its note reach Beta and never Acme", async () => {
    const bos = await listPortalTimeline(principal(bo, beta), { projectId: pBeta });
    expect(JSON.stringify(bos)).toContain(S.betaNote);
    for (const projectId of [pOn]) {
      expectNoSentinel(await listPortalTimeline(principal(carol), { projectId }));
    }
    expectNoSentinel(await listPortalDocuments(principal(carol)));
  });
});

describe("a new version of a deliverable", () => {
  it("leaves a decision standing, pinned to its version, and lets staff ask again", async () => {
    await version(deliverableId, { projectId: pOn }, `second draft ${run}\n`);
    const after = await f.platform.document.findFirstOrThrow({ where: { id: deliverableId } });
    expect(after).toMatchObject({ approvalStatus: "CHANGES_REQUESTED", approvalVersionNumber: 1, approvalNote: SHOWN.note });
    // The portal says both: the newest is v2, the decision concerned v1.
    const { documents } = await listPortalDocuments(principal(carol));
    const d = documents.find((x) => x.id === deliverableId)!;
    expect(d.version.number).toBe(2);
    expect(d.approval).toMatchObject({ status: "CHANGES_REQUESTED", versionNumber: 1, canDecide: false });
    // Staff ask again, about v2; the old answer and its note go with the ask.
    const ask = await askAboutFile(deliverableId);
    expect(ask.versionNumber).toBe(2);
    expect((await auditRows("document.approval_requested", deliverableId)).map((a) => a.metadata)).toContainEqual(
      expect.objectContaining({ versionNumber: 2, previous: "CHANGES_REQUESTED" }),
    );
    const asked = await f.platform.document.findFirstOrThrow({ where: { id: deliverableId } });
    expect(asked).toMatchObject({
      approvalStatus: "PENDING",
      approvalVersionNumber: 2,
      approvalDecidedAt: null,
      approvalByContactId: null,
      approvalNote: null,
    });
  });

  it("voids an OPEN ask — the client must not approve bytes they never saw", async () => {
    await version(deliverableId, { projectId: pOn }, `third draft ${run}\n`);
    const row = await f.platform.document.findFirstOrThrow({ where: { id: deliverableId } });
    expect(row).toMatchObject({ approvalStatus: "NOT_REQUESTED", approvalRequestedAt: null, approvalVersionNumber: null });
    // …and the contact can no longer decide it.
    expect(await authzReason(answerDeliverable(principal(carol), deliverableId, "APPROVED"))).toBe("NOT_FOUND");
    // A standing approval of the newest version is nothing to ask about;
    // of an older one, it is.
    await askAboutFile(deliverableId);
    await answerDeliverable(principal(carol), deliverableId, "APPROVED");
    expect(await domainCode(askAboutFile(deliverableId))).toBe("SIGNOFF_ALREADY_APPROVED");
    await version(deliverableId, { projectId: pOn }, `fourth draft ${run}\n`);
    expect(await domainCode(askAboutFile(deliverableId))).toBe("resolved");
  });

  it("a version's approval is final until re-asked, and an approved version is not re-asked", async () => {
    expect(await domainCode(putToClient(askedId))).toBe("SIGNOFF_ALREADY_APPROVED");
    // Changes requested → re-asked → the client's earlier words go with the ask.
    await answerVersion(principal(carol), stillAskedId, "CHANGES_REQUESTED", `fix ${run}`);
    expect(await domainCode(putToClient(stillAskedId))).toBe("resolved");
    const row = await f.platform.projectVersion.findFirstOrThrow({ where: { id: stillAskedId } });
    expect(row).toMatchObject({ approvalStatus: "PENDING", approvalDecidedAt: null, approvalByContactId: null, approvalNote: null });
    expect(await auditRows("project_version.approval_requested", stillAskedId)).toHaveLength(2);
  });
});

describe("somebody at the agency always hears the answer (C117)", () => {
  const toldOf = async (entityId: string) => (await inboxRows(entityId)).map((n) => [n.receiverId, n.reason]);

  it("nobody on the project, nor on its client: the owner", async () => {
    // Bo's answer, given in the fixture: Beta and its project have nobody on them.
    expect(await toldOf(betaDeliverableId)).toEqual([[f.seats.owner.memberId, "OWNER"]]);
  });

  it("a deliverable shared with the company itself: the client's people, not somebody on one of its projects", async () => {
    // The employee is on Acme's project; the manager is put on Acme itself.
    await f.platform.memberClient.create({
      data: { tenantId: f.tenantId, clientId: acme, memberId: f.seats.manager.memberId },
    });
    await answerDeliverable(principal(carol), companyDeliverableId, "APPROVED");
    expect(await toldOf(companyDeliverableId)).toEqual([[f.seats.manager.memberId, "CLIENT_MEMBER"]]);
  });
});

/**
 * ASKED BEFORE THE LAUNCH (slice 152, founder decision C119). Last in the file:
 * it adds versions to Acme's project, which the tests above count.
 */
describe("a version the client is asked about before it is launched", () => {
  const owner = () => ctxOf("owner");
  const label = `7.${run.slice(0, 3)}`;
  const words = { title: `New start page ${run}`, releaseNotes: `Faster, and in your colours ${run}` };
  let id: string;

  /** What Carol's own transaction finds under this id: RLS and nothing else. */
  const seen = () =>
    asCarol((tx) => tx.projectVersion.findFirst({ where: { id }, select: { version: true, status: true } }));
  const onTheRail = async (who = principal(carol)) =>
    (await listPortalTimeline(who, { projectId: pOn })).entries.find(
      (e): e is Extract<PortalTimelineEntry, { kind: "version_shipped" | "version_asked" }> =>
        (e.kind === "version_shipped" || e.kind === "version_asked") && e.id === id,
    );
  const waiting = async () => (await listPortalPendingVersions(principal(carol))).map((v) => v.id);

  beforeAll(async () => {
    ({ id } = await createVersion(owner(), { projectId: pOn, version: label, ...words }));
  });

  it("is nobody's but the team's until it is put to the client", async () => {
    expect(await seen()).toBeNull();
    expect(await onTheRail()).toBeUndefined();
    expect(await waiting()).not.toContain(id);
    // Nor can one be opened by giving it a page to look at: a link belongs to an ask.
    await expect(
      f.platform.projectVersion.updateMany({ where: { id }, data: { approvalUrl: "https://staging.acme.se/" } }),
    ).rejects.toThrow(/project_version_approval_url_shape|check constraint/);
  });

  it("says who can answer before it is asked: the main contacts who are in, or on their way", async () => {
    // Dan is no main contact, and Sue's access is paused.
    expect(await readProjectAsk(owner(), pOn)).toEqual({ approvers: [{ name: "Carol", invited: false }], mailed: true });
    const ivy = randomUUID();
    await f.platform.contact.create({
      data: { id: ivy, tenantId: f.tenantId, clientId: beta, name: "Ann Invited", email: `psign-ivy-${run}@test.invalid`, portalProfile: "CONTACT_PRIMARY", portalStatus: "INVITED", invitedAt: new Date() },
    });
    // Those who can answer now come first, whatever they are called.
    expect((await readProjectAsk(owner(), pBeta)).approvers).toEqual([
      { name: "Bo", invited: false },
      { name: "Ann Invited", invited: true },
    ]);
    await f.platform.contact.delete({ where: { id: ivy } });
  });

  it("refuses a page no client could open, or that hands them somebody's password", async () => {
    for (const link of ["javascript:alert(1)", "https://me:secret@staging.acme.se/", "localhost:3000", "ftp://acme.se/x", "https://"]) {
      expect(await domainCode(putToClient(id, link)), link).toBe("APPROVAL_LINK_INVALID");
    }
    expect(await seen()).toBeNull();
  });

  it("is not put to them in words the member has not read, whether they were changed before or are being changed now", async () => {
    for (const read of [{ title: `An older title ${run}` }, { releaseNotes: null }, { version: "7.0" }]) {
      expect(await domainCode(putToClient(id, undefined, read)), JSON.stringify(read)).toBe("VERSION_CHANGED");
    }
    expect(await seen()).toBeNull();
    expect(await auditRows("project_version.approval_requested", id)).toEqual([]);

    const words: VersionSeen = { version: `5.${run.slice(0, 3)}`, title: `As read ${run}`, releaseNotes: null, answeredAt: null };
    const raced = (await createVersion(owner(), { projectId: pOn, version: words.version, title: words.title })).id;
    const row = { where: { id: raced }, select: { id: true } } as const;
    const asked = await whileHeld(
      (tx) => tx.projectVersion.update({ ...row, data: { title: `Half a thought ${run}` } }),
      () => domainCode(requestVersionSignoff(owner(), raced, { seen: words })),
    );
    expect(asked).toBe("VERSION_CHANGED");
    // Nor the other way round: put to the client while somebody was still typing.
    const changed = await whileHeld(
      (tx) => tx.projectVersion.update({ ...row, data: { approvalStatus: "PENDING", approvalRequestedAt: new Date() } }),
      () => domainCode(updateVersion(owner(), raced, { title: `Too late ${run}` })),
    );
    expect(changed).toBe("VERSION_ASKED");
    expect((await seenOf(raced)).title).toBe(`Half a thought ${run}`);
    await f.platform.projectVersion.delete(row);
  });

  it("nor is it launched in words the member has not read: from the launch on they are the client's to read", async () => {
    const raced = (await createVersion(owner(), { projectId: pOn, version: `11.${run.slice(0, 3)}`, title: `As read ${run}` })).id;
    const read = await seenOf(raced);
    for (const other of [{ title: `An older title ${run}` }, { releaseNotes: "Another" }, { version: "11.0" }]) {
      expect(await domainCode(launch(raced, other)), JSON.stringify(other)).toBe("VERSION_CHANGED");
    }
    const launched = await whileHeld(
      (tx) => tx.projectVersion.update({ where: { id: raced }, data: { title: `Half a thought ${run}` }, select: { id: true } }),
      () => domainCode(launch(raced, read)),
    );
    expect(launched).toBe("VERSION_CHANGED");
    expect(await f.platform.projectVersion.findFirst({ where: { id: raced }, select: { status: true, shippedAt: true } })).toEqual({
      status: "DRAFT",
      shippedAt: null,
    });
    expect(await auditRows("project_version.shipped", raced)).toEqual([]);

    // The log says where the question stood as it was launched: taken back a moment before, it was none.
    await putToClient(raced);
    const asRead = await seenOf(raced);
    await whileHeld(
      (tx) =>
        tx.projectVersion.update({
          where: { id: raced },
          data: { approvalStatus: "NOT_REQUESTED", approvalRequestedAt: null, approvalUrl: null },
          select: { id: true },
        }),
      () => launch(raced, asRead),
    );
    expect((await auditRows("project_version.shipped", raced))[0]).toMatchObject({ metadata: { approval: "NOT_REQUESTED" } });
    await f.platform.projectVersion.delete({ where: { id: raced }, select: { id: true } });

    // And whether it was launched already as they were asked: a colleague did it a moment before.
    const { id: late } = await createVersion(owner(), { projectId: pOn, version: `5.2.${run.slice(0, 3)}` });
    const asDraft = await seenOf(late);
    await whileHeld(
      (tx) => tx.projectVersion.update({ where: { id: late }, data: { status: "SHIPPED", shippedAt: new Date() }, select: { id: true } }),
      () => requestVersionSignoff(owner(), late, { seen: asDraft }),
    );
    expect((await auditRows("project_version.approval_requested", late))[0]).toMatchObject({ metadata: { launched: true } });
    await f.platform.projectVersion.delete({ where: { id: late }, select: { id: true } });
  });

  it("is theirs to see from the ask on, with the page to look at and its words as they stand", async () => {
    await putToClient(id, "staging.acme.se/start?v=2");
    expect(await seen()).toEqual({ version: label, status: "DRAFT" });
    const askedAt = await askOf("projectVersion", id);
    expect(await onTheRail()).toEqual({
      kind: "version_asked",
      id,
      at: askedAt,
      version: label,
      ...words,
      approval: {
        status: "PENDING",
        askedAt,
        decidedAt: null,
        note: null,
        canDecide: true,
        link: "https://staging.acme.se/start?v=2",
      },
    });
    // A helper reads it and opens the page; the answer is not theirs to give.
    expect((await onTheRail(principal(dan)))!.approval).toMatchObject({ canDecide: false, link: expect.any(String) });
    expect(await waiting()).toContain(id);
    // Beta reads nothing of it.
    expect(JSON.stringify(await listPortalTimeline(principal(bo, beta), { projectId: pBeta }))).not.toContain(words.title);
    // The log says that there was a page, and that it was not launched; never which page.
    const [asked] = await auditRows("project_version.approval_requested", id);
    expect(asked).toMatchObject({ actorType: "MEMBER", metadata: { launched: false, link: true, previous: "NOT_REQUESTED" } });
    expect(JSON.stringify(asked)).not.toContain("staging.acme.se");
  });

  it("does not change under them, whoever writes", async () => {
    for (const patch of [{ title: "Another" }, { releaseNotes: "Another" }, { version: "7.9" }]) {
      expect(await domainCode(updateVersion(owner(), id, patch))).toBe("VERSION_ASKED");
    }
    for (const data of [{ title: "Another" }, { releaseNotes: null }, { version: "7.9" }, { approvalUrl: "https://other.acme.se/" }]) {
      await expect(f.platform.projectVersion.updateMany({ where: { id }, data })).rejects.toThrow(/VERSION_WORDS_STAND/);
    }
    // The client's own transaction may answer, and may not touch the page.
    await expect(
      asCarol((tx) => tx.projectVersion.updateMany({ where: { id }, data: { approvalUrl: null } })),
    ).rejects.toThrow(/PORTAL_COLUMNS|row-level security/);
  });

  it("taken back, it is out of their sight again, and an answer to that question reaches no later one", async () => {
    const first = await askOf("projectVersion", id);
    expect(await withdrawVersionSignoff(owner(), id)).toEqual({ withdrawn: true });
    expect(await withdrawVersionSignoff(owner(), id)).toEqual({ withdrawn: false });
    expect(await auditRows("project_version.approval_withdrawn", id)).toHaveLength(1);
    expect(await f.platform.projectVersion.findFirst({ where: { id } })).toMatchObject({
      approvalStatus: "NOT_REQUESTED",
      approvalRequestedAt: null,
      approvalUrl: null,
    });
    expect(await seen()).toBeNull();
    expect(await onTheRail()).toBeUndefined();

    // Rewritten and asked again, while Carol's page still shows the first question.
    await updateVersion(owner(), id, { releaseNotes: `Without the video ${run}` });
    await putToClient(id);
    const late = { decision: "APPROVED" as const, note: null, askedAt: first };
    expect(await authzReason(decidePortalVersion(principal(carol), id, late))).toBe("NOT_FOUND");
    expect(await f.platform.projectVersion.findFirst({ where: { id } })).toMatchObject({
      approvalStatus: "PENDING",
      approvalDecidedAt: null,
    });
    // Asked without a page, there is none to open.
    expect((await onTheRail())!.approval.link).toBeNull();
  });

  it("sent back, it is the team's to rewrite under the name the client knows, who reads nothing half-written", async () => {
    await answerVersion(principal(carol), id, "CHANGES_REQUESTED", `the colours are off ${run}`);
    await updateVersion(owner(), id, { title: `Half a ti ${run}`, releaseNotes: `half a sen ${run}` });
    expect(await onTheRail()).toMatchObject({
      kind: "version_asked",
      version: label,
      title: null,
      releaseNotes: null,
      approval: { status: "CHANGES_REQUESTED", note: `the colours are off ${run}`, canDecide: false, link: null },
    });
    expect(await domainCode(updateVersion(owner(), id, { version: "7.9" }))).toBe("VERSION_NAME_STANDS");
    await expect(f.platform.projectVersion.updateMany({ where: { id }, data: { version: "7.9" } })).rejects.toThrow(/VERSION_WORDS_STAND/);
    // The question has been answered: there is none to take back.
    expect(await domainCode(withdrawVersionSignoff(owner(), id))).toBe("SIGNOFF_ALREADY_ANSWERED");
    // Asked again, they read it whole.
    await updateVersion(owner(), id, { title: words.title, releaseNotes: `In the right colours ${run}` });
    await putToClient(id, "https://staging.acme.se/");
    expect(await onTheRail()).toMatchObject({
      title: words.title,
      releaseNotes: `In the right colours ${run}`,
      approval: { status: "PENDING", note: null },
    });
  });

  it("one they sent back can be hidden from them, by a member who has read what they answered; a launched one stays", async () => {
    const make = async (no: number) => (await createVersion(owner(), { projectId: pOn, version: `${no}.${run.slice(0, 3)}` })).id;
    const answered = async (which: string) =>
      (await f.platform.projectVersion.findFirstOrThrow({ where: { id: which }, select: { approvalDecidedAt: true } })).approvalDecidedAt!;
    const inSight = async (which: string) =>
      (await listPortalTimeline(principal(carol), { projectId: pOn })).entries.some((e) => e.id === which);

    const dropped = await make(6);
    await putToClient(dropped);
    await answerVersion(principal(carol), dropped, "CHANGES_REQUESTED", `not like this ${run}`);
    const first = await answered(dropped);
    // Asked again, then answered again, while somebody's page still shows the first answer.
    await putToClient(dropped);
    expect(await domainCode(withdrawVersionSignoff(owner(), dropped, first))).toBe("SIGNOFF_ALREADY_REQUESTED");
    await answerVersion(principal(carol), dropped, "CHANGES_REQUESTED", `nor like this ${run}`);
    expect(await domainCode(withdrawVersionSignoff(owner(), dropped, first))).toBe("SIGNOFF_ALREADY_ANSWERED");
    // Nor does that page ask again over the answer it has not shown, or launch the version past it.
    expect(await domainCode(putToClient(dropped, undefined, { answeredAt: first }))).toBe("SIGNOFF_ALREADY_ANSWERED");
    expect(await domainCode(launch(dropped, { answeredAt: first }))).toBe("SIGNOFF_ALREADY_ANSWERED");
    expect(await f.platform.projectVersion.findFirst({ where: { id: dropped } })).toMatchObject({
      status: "DRAFT",
      approvalStatus: "CHANGES_REQUESTED",
      approvalNote: `nor like this ${run}`,
    });
    expect(await inSight(dropped)).toBe(true);

    expect(await withdrawVersionSignoff(owner(), dropped, await answered(dropped))).toEqual({ withdrawn: true });
    expect(await inSight(dropped)).toBe(false);
    expect(await f.platform.projectVersion.findFirst({ where: { id: dropped } })).toMatchObject({
      approvalStatus: "NOT_REQUESTED",
      approvalDecidedAt: null,
      approvalByContactId: null,
      approvalNote: null,
    });
    expect((await auditRows("project_version.approval_withdrawn", dropped))[0]).toMatchObject({ metadata: { previous: "CHANGES_REQUESTED" } });
    // Asked again from a page that still shows their answer: there is none now, and what stands there is to be read first.
    expect(await domainCode(putToClient(dropped, undefined, { answeredAt: first }))).toBe("VERSION_CHANGED");
    // The team's own again, name and all.
    expect(await domainCode(updateVersion(owner(), dropped, { version: `6.x.${run.slice(0, 3)}` }))).toBe("resolved");

    const live = await make(10);
    await launch(live);
    await putToClient(live);
    await answerVersion(principal(carol), live, "CHANGES_REQUESTED", `the footer ${run}`);
    expect(await domainCode(withdrawVersionSignoff(owner(), live, await answered(live)))).toBe("ALREADY_SHIPPED");
    expect(await inSight(live)).toBe(true);
  });

  it("approved, it stands as it is and is launched on the agency's own day", async () => {
    await answerVersion(principal(carol), id, "APPROVED");
    expect(await domainCode(updateVersion(owner(), id, { title: "Another" }))).toBe("VERSION_APPROVED");
    await expect(
      f.platform.projectVersion.updateMany({ where: { id }, data: { title: "Another" } }),
    ).rejects.toThrow(/VERSION_WORDS_STAND/);
    expect(await onTheRail()).toMatchObject({ kind: "version_asked", approval: { status: "APPROVED", link: null } });
    const { shippedAt } = await launch(id);
    expect(await onTheRail()).toMatchObject({ kind: "version_shipped", at: shippedAt, approval: { status: "APPROVED" } });
    expect((await auditRows("project_version.shipped", id))[0]).toMatchObject({ metadata: { approval: "APPROVED" } });
  });

  it("launched while they are still thinking, it can be answered all the same", async () => {
    const live = (await createVersion(owner(), { projectId: pOn, version: `8.${run.slice(0, 3)}` })).id;
    await putToClient(live);
    await launch(live);
    expect(await waiting()).toContain(live);
    expect(await answerVersion(principal(carol), live, "APPROVED")).toMatchObject({ status: "APPROVED", changed: true });
    expect(await domainCode(launch(live))).toBe("ALREADY_SHIPPED");
  });
});

describe("a question about a file, taken back (slice 152)", () => {
  it("leaves the file where the client sees it, with nothing to answer", async () => {
    const id = await upload(`logo-${run}.txt`, "CLIENT_VISIBLE", { projectId: pOn }, "DELIVERABLE");
    // Who can answer comes back with the ask, so that the menu can say when nobody can.
    expect((await askAboutFile(id)).approvers).toEqual([{ name: "Carol", invited: false }]);
    expect(await withdrawDocumentSignoff(ctxOf("owner"), id)).toEqual({ withdrawn: true });
    expect(await withdrawDocumentSignoff(ctxOf("owner"), id)).toEqual({ withdrawn: false });
    expect((await auditRows("document.approval_withdrawn", id))[0]).toMatchObject({
      actorType: "MEMBER",
      metadata: { clientId: acme, projectId: pOn, versionNumber: 1 },
    });
    const file = (await listPortalDocuments(principal(carol))).documents.find((d) => d.id === id);
    expect(file!.approval).toMatchObject({ status: "NOT_REQUESTED", askedAt: null, canDecide: false });
    // The client was quicker: their answer stands.
    await askAboutFile(id);
    await answerDeliverable(principal(carol), id, "APPROVED");
    expect(await domainCode(withdrawDocumentSignoff(ctxOf("owner"), id))).toBe("SIGNOFF_ALREADY_ANSWERED");
  });
});

describe("a question about a file is about what the member had before them (slice 153)", () => {
  const stands = (id: string) =>
    f.platform.document.findUniqueOrThrow({
      where: { id },
      select: { visibility: true, approvalStatus: true, approvalVersionNumber: true, approvalNote: true },
    });

  it("not about a version put there since, whether before or at that very moment", async () => {
    const id = await upload(`poster-${run}.txt`, "CLIENT_VISIBLE", { projectId: pOn }, "DELIVERABLE");
    await version(id, { projectId: pOn }, `poster two ${run}\n`);
    expect(await domainCode(askAboutFile(id, { version: 1 }))).toBe("FILE_CHANGED");
    const { fileObjectId } = await f.platform.fileVersion.findFirstOrThrow({ where: { documentId: id }, select: { fileObjectId: true } });
    const asked = await whileHeld(
      async (tx) => {
        // As `addVersion` does it: the row first, then the version.
        await tx.document.update({ where: { id }, data: { updatedAt: new Date() }, select: { id: true } });
        await tx.fileVersion.create({ data: { tenantId: f.tenantId, documentId: id, versionNumber: 3, fileObjectId }, select: { id: true } });
      },
      () => domainCode(askAboutFile(id, { version: 2 })),
    );
    expect(asked).toBe("FILE_CHANGED");
    expect(await stands(id)).toMatchObject({ approvalStatus: "NOT_REQUESTED", approvalVersionNumber: null });
    expect(await auditRows("document.approval_requested", id)).toEqual([]);
  });

  it("not over an answer nobody here has read, which stands with its words", async () => {
    const id = await upload(`flyer-${run}.txt`, "CLIENT_VISIBLE", { projectId: pOn }, "DELIVERABLE");
    await askAboutFile(id);
    await answerDeliverable(principal(carol), id, "CHANGES_REQUESTED", `Larger logo ${run}`);
    // The page still said that they had been asked.
    expect(await domainCode(askAboutFile(id, { answeredAt: null }))).toBe("SIGNOFF_ALREADY_ANSWERED");
    // Nor when it is a second answer, after a colleague's question, and they have read the first.
    expect(await domainCode(askAboutFile(id, { answeredAt: new Date("2026-01-01T10:00:00Z") }))).toBe("SIGNOFF_ALREADY_ANSWERED");
    expect(await stands(id)).toMatchObject({ approvalStatus: "CHANGES_REQUESTED", approvalNote: `Larger logo ${run}` });
    expect(await domainCode(askAboutFile(id))).toBe("resolved");
  });

  it("not about one a colleague is making private at that moment", async () => {
    const id = await upload(`draft-${run}.txt`, "CLIENT_VISIBLE", { projectId: pOn }, "DELIVERABLE");
    const asked = await whileHeld(
      (tx) => tx.document.update({ where: { id }, data: { visibility: "INTERNAL" }, select: { id: true } }),
      () => domainCode(askAboutFile(id)),
    );
    expect(asked).toBe("FILE_CHANGED");
    expect(await stands(id)).toMatchObject({ visibility: "INTERNAL", approvalStatus: "NOT_REQUESTED" });
  });
});

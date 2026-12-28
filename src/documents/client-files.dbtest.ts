import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { AuthzError } from "@/authz/errors";
import { deleteContact } from "@/clients/service";
import { expirePendingUploads } from "@/jobs/expire-pending-uploads";
import type { TenantDb } from "@/db";
import { DomainError } from "@/lib/domain-error";
import { retryOnContention } from "@/lib/retry";
import { setupTenant, whileHeld } from "@/members/dbtest-fixture";
import { changeItemVisibility, createComment, createPortalComment, listTriage, triageItem } from "@/modules/work";
import { createPortalRequest, replyWithPortalFiles } from "@/modules/work/portal-writes";
import { announcePortalComment } from "@/modules/work/comment-announce";
import { ONE_PRESS_MS, SAME_PRESS_MS } from "@/modules/work/same-press";
import { synthesiseContactPrincipal } from "@/portal";
import { lockContactBudget } from "@/portal/contact-budget-lock";
import { setModuleEnabled } from "@/preferences/service";
import { getStorage, LocalDiskTransport, setStorage } from "@/storage";

import { FILES_AT_ONCE, MAX_UPLOAD_BYTES } from "./allowlist";
import { listPortalDocuments, PORTAL_DOCUMENT_LIMIT } from "./portal";
import {
  addVersion,
  changeVisibility,
  commitUpload,
  createUpload,
  listDocuments,
  requestDocumentSignoff,
  type DocumentCtx,
} from "./service";
import { COMMITTED_WITHIN_MS, RELEASED_AFTER_MS } from "./upload-age";
import { UPLOAD_BYTES_PER_DAY, UPLOADS_PER_DAY, UPLOADS_PER_HOUR } from "./upload-budget";
import { sendPortalFiles, startPortalUpload } from "./upload-portal-writes";

/**
 * FILES THAT COME FROM A CLIENT, AND A NEW VERSION FROM THE AGENCY, against the real
 * database (slice 153; founder decision C119 (b)).
 *
 * WHAT ONLY A DATABASE CAN SAY: that a person can send their OWN waiting uploads and
 * nobody else's, that what they send is theirs, shown and on the project they named
 * whatever stands in the request, that two presses send once and a press whose answer
 * was lost is answered and not repeated, that all of it is sent or none, that the
 * budget holds on the database's own count, and that of two people changing one file
 * at the same moment the second is told.
 *
 * Tenant slug prefix `cfil-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

vi.mock("@/storage", async (original) => {
  const real = await original<typeof import("@/storage")>();
  return { ...real, getStorage: vi.fn(real.getStorage) };
});

vi.mock("@/lib/retry", async (original) => {
  const real = await original<typeof import("@/lib/retry")>();
  return { ...real, retryOnContention: vi.fn(real.retryOnContention) };
});
vi.mock("@/modules/work/comment-announce", async (original) => {
  const real = await original<typeof import("@/modules/work/comment-announce")>();
  return { ...real, announcePortalComment: vi.fn(real.announcePortalComment) };
});

const run = randomUUID().slice(0, 8);
const HOUR = 60 * 60_000;

let f: Awaited<ReturnType<typeof setupTenant>>;
let storage: LocalDiskTransport;
const storageDir = mkdtempSync(join(tmpdir(), "fortleva-cfil-"));

const ids = {
  acme: randomUUID(),
  beta: randomUUID(),
  pOn: randomUUID(),
  pOff: randomUUID(),
  pArchived: randomUUID(),
  pBeta: randomUUID(),
  /** Acme's main contact, a helper of theirs, and one the agency has paused. */
  carol: randomUUID(),
  dan: randomUUID(),
  sue: randomUUID(),
  /** Another client's. */
  bo: randomUUID(),
};
type Person = "carol" | "dan" | "sue" | "bo";

const owner = (): DocumentCtx => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });
const as = (who: Person) =>
  synthesiseContactPrincipal(f.tenantId, {
    id: ids[who],
    tenantId: f.tenantId,
    clientId: who === "bo" ? ids.beta : ids.acme,
  });

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** The browser's half of an upload, performed in process: the headers it was handed, as they stand. */
async function putBytes(url: string, headers: Readonly<Record<string, string>>, body: Uint8Array): Promise<void> {
  const key = new URL(url).pathname
    .replace(/^\/api\/dev-storage\//, "")
    .split("/")
    .map(decodeURIComponent)
    .join("/");
  const res = await storage.handlePut(new Request(url, { method: "PUT", headers, body: Buffer.from(body) }), key);
  expect(res.status).toBe(200);
}

const describeFile = (name: string, body: Uint8Array) => ({
  name,
  contentType: "text/plain",
  sizeBytes: body.byteLength,
  sha256: sha(body),
});

/** Picked and on the storage, not sent: the id the form would post. */
async function waitingFrom(who: Person, name: string): Promise<string> {
  const body = bytesOf(`${name}\n`);
  const door = await startPortalUpload(await as(who), describeFile(name, body));
  await putBytes(door.url, door.headers, body);
  return door.id;
}

/** The agency's own: a waiting upload, and a file. */
async function waitingFromTheAgency(name: string): Promise<string> {
  const body = bytesOf(`${name}, from the agency\n`);
  const door = await createUpload(owner(), describeFile(name, body));
  await putBytes(door.uploadUrl, door.headers, body);
  return door.fileObjectId;
}
async function agencyFile(
  name: string,
  at: { clientId?: string; projectId?: string } = { projectId: ids.pOn },
  visibility: "INTERNAL" | "CLIENT_VISIBLE" = "CLIENT_VISIBLE",
  kind: "GENERAL" | "DELIVERABLE" = "GENERAL",
): Promise<string> {
  const fileObjectId = await waitingFromTheAgency(name);
  const { documentId } = await commitUpload(owner(), { fileObjectId, ...at, visibility, kind });
  return documentId;
}

/** What a refusal says of itself: a domain code, or the reason of a denial. */
async function no(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "went through";
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
}

const theirDocuments = (who: Person) =>
  f.platform.document.findMany({
    where: { tenantId: f.tenantId, createdByContactId: ids[who] },
    include: { versions: { include: { fileObject: true } } },
    orderBy: { id: "asc" },
  });
const objectOf = (id: string) => f.platform.fileObject.findUniqueOrThrow({ where: { id } });
const versionsOf = (documentId: string) => f.platform.fileVersion.count({ where: { documentId } });
const bytesUsed = async (): Promise<number> =>
  Number((await f.platform.tenant.findUniqueOrThrow({ where: { id: f.tenantId } })).storageUsedBytes);
const notices = () =>
  f.platform.notification.findMany({ where: { tenantId: f.tenantId, kind: "file.client_sent" }, orderBy: { id: "asc" } });
/** They came on an earlier day, and nobody has opened them since. */
async function aDayAgo(told: Awaited<ReturnType<typeof notices>>): Promise<void> {
  expect(told.length).toBeGreaterThan(0);
  for (const n of told) {
    const dedupeKey = n.dedupeKey!.replace(/\d{4}-\d{2}-\d{2}$/, "2026-01-01");
    expect(dedupeKey).not.toBe(n.dedupeKey);
    await f.platform.notification.update({ where: { id: n.id }, data: { dedupeKey }, select: { id: true } });
  }
}

async function nothingSent(): Promise<void> {
  const db = f.platform;
  const all = { where: { tenantId: f.tenantId } };
  await db.notification.deleteMany(all);
  await db.emailOutbox.deleteMany(all);
  await db.comment.deleteMany(all);
  await db.fileVersion.deleteMany(all);
  await db.document.deleteMany(all);
  await db.fileObject.deleteMany(all);
  await db.workItemActivity.deleteMany(all);
  await db.workItem.deleteMany(all);
}

beforeAll(async () => {
  storage = new LocalDiskTransport(storageDir);
  setStorage(storage);
  f = await setupTenant("cfil");
  const db = f.platform;
  const up = run.slice(0, 3).toUpperCase();
  const tenantId = f.tenantId;
  await db.client.createMany({
    data: [
      { id: ids.acme, tenantId, name: `Acme ${run}` },
      { id: ids.beta, tenantId, name: `Beta ${run}` },
    ],
  });
  await db.project.createMany({
    data: [
      { id: ids.pOn, tenantId, clientId: ids.acme, key: `CFA${up}`, name: `Site ${run}`, portalEnabled: true },
      { id: ids.pOff, tenantId, clientId: ids.acme, key: `CFB${up}`, name: `Off ${run}`, portalEnabled: false },
      {
        id: ids.pArchived,
        tenantId,
        clientId: ids.acme,
        key: `CFC${up}`,
        name: `Archived ${run}`,
        portalEnabled: true,
        status: "ARCHIVED",
        archivedAt: new Date("2026-01-01T00:00:00Z"),
      },
      { id: ids.pBeta, tenantId, clientId: ids.beta, key: `CFD${up}`, name: `Beta site ${run}`, portalEnabled: true },
    ],
  });
  let rank = 0;
  for (const category of ["BACKLOG", "TODO", "IN_PROGRESS", "DONE", "CANCELLED", "TRIAGE"] as const) {
    await db.workflowState.create({
      data: {
        tenantId,
        projectId: ids.pOn,
        name: `${category}-${run}`,
        category,
        rank: `a${(rank++).toString().padStart(4, "0")}`,
        isDefault: category === "BACKLOG",
      },
    });
  }
  const person = (who: Person, name: string, portalProfile: "CONTACT_PRIMARY" | "CONTACT_COLLABORATOR") => ({
    id: ids[who],
    tenantId,
    clientId: who === "bo" ? ids.beta : ids.acme,
    name,
    email: `cfil-${who}-${run}@test.invalid`,
    portalProfile,
    portalStatus: who === "sue" ? ("SUSPENDED" as const) : ("ACTIVE" as const),
    invitedAt: new Date("2026-09-01T09:00:00Z"),
    activatedAt: new Date("2026-09-02T09:00:00Z"),
    emailVerified: true,
  });
  await db.contact.createMany({
    data: [
      person("carol", "Carol", "CONTACT_PRIMARY"),
      person("dan", "Dan", "CONTACT_COLLABORATOR"),
      person("sue", "Sue", "CONTACT_PRIMARY"),
      person("bo", "Bo", "CONTACT_PRIMARY"),
    ],
  });
}, 120_000);

afterEach(nothingSent, 60_000);

afterAll(async () => {
  // A failed beforeAll leaves `f` unset, and Prisma drops an undefined filter.
  if (f?.tenantId) {
    const all = { where: { tenantId: f.tenantId } };
    await nothingSent();
    await f.platform.workflowState.deleteMany(all);
    await f.platform.contact.deleteMany(all);
    await f.platform.project.deleteMany(all);
    await f.platform.client.deleteMany(all);
    await f.platform.tenantCounter.deleteMany(all);
    await f.platform.tenantPreference.deleteMany(all);
    await f.cleanup();
  }
  rmSync(storageDir, { recursive: true, force: true });
}, 120_000);

describe("a client sends files from their Files page", () => {
  it("on a project: theirs, shown and counted, and the agency is told once until somebody has read it", async () => {
    const used = await bytesUsed();
    const fileIds = [await waitingFrom("carol", `one-${run}.txt`), await waitingFrom("carol", `two-${run}.txt`)];
    // Before Send there is nothing the agency could find.
    expect(await theirDocuments("carol")).toEqual([]);
    expect(await sendPortalFiles(await as("carol"), { fileIds, projectId: ids.pOn })).toEqual({ sent: 2 });

    const documents = await theirDocuments("carol");
    expect(documents.map((d) => d.name).sort()).toEqual([`one-${run}.txt`, `two-${run}.txt`]);
    for (const d of documents) {
      expect(d).toMatchObject({
        clientId: ids.acme,
        projectId: ids.pOn,
        visibility: "CLIENT_VISIBLE",
        portalEnabled: true,
        kind: "GENERAL",
        attachedToId: null,
        createdByMemberId: null,
      });
      expect(d.versions).toHaveLength(1);
      expect(d.versions[0]).toMatchObject({ versionNumber: 1, uploadedByContactId: ids.carol, uploadedByMemberId: null });
      expect(d.versions[0]!.fileObject).toMatchObject({ status: "COMMITTED", createdByContactId: ids.carol });
    }
    const size = documents.reduce((sum, d) => sum + Number(d.versions[0]!.fileObject.sizeBytes), 0);
    expect(await bytesUsed()).toBe(used + size);

    // Told: people who can open it, in one unread notice each, however often they press Send.
    const told = await notices();
    expect(told.length).toBeGreaterThan(0);
    for (const n of told) expect(n).toMatchObject({ receiverType: "MEMBER", projectId: ids.pOn, clientId: ids.acme });
    await sendPortalFiles(await as("carol"), { fileIds: [await waitingFrom("carol", `three-${run}.txt`)], projectId: ids.pOn });
    expect(await notices()).toHaveLength(told.length);

    // In the log as the client person's own doing, with how many and never what they are called.
    const sent = (await f.audits("portal.files_sent")).filter((a) => a.targetId === ids.pOn);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ actorType: "CONTACT", actorId: ids.carol, targetType: "Project" });
    expect(sent[0]!.metadata).toMatchObject({ files: 2, sizeBytes: size });
    expect(JSON.stringify(sent)).not.toContain(`one-${run}`);

    // A colleague sees whose they are; another client sees nothing.
    const shown = async (who: Person) =>
      (await listPortalDocuments(await as(who))).documents.map((d) => [d.name, d.sentBy, d.cameAt]).sort();
    expect((await shown("carol"))[0]).toEqual([`one-${run}.txt`, { name: "Carol", you: true }, null]);
    expect((await shown("dan"))[0]).toEqual([`one-${run}.txt`, { name: "Carol", you: false }, null]);
    expect(await shown("bo")).toEqual([]);
    // And the agency's own list says it too.
    const listed = (await listDocuments(owner())).find((d) => d.name === `one-${run}.txt`)!;
    expect(listed.sentBy).toEqual({ name: "Carol" });
    expect(listed).toMatchObject({ archived: false, place: { client: `Acme ${run}`, project: { name: `Site ${run}` } } });
  });

  it("is told of again the next day, though nobody has opened the first notice", async () => {
    const send = async (name: string) =>
      sendPortalFiles(await as("carol"), { fileIds: [await waitingFrom("carol", `${name}-${run}.txt`)], projectId: ids.pOn });
    await send("monday");
    const told = await notices();
    await aDayAgo(told);
    await send("tuesday");
    expect(await notices()).toHaveLength(2 * told.length);
  });

  it("on the company itself, when no project is named", async () => {
    await sendPortalFiles(await as("dan"), { fileIds: [await waitingFrom("dan", `vat-${run}.txt`)], projectId: null });
    const [document] = await theirDocuments("dan");
    expect(document).toMatchObject({ clientId: ids.acme, projectId: null, portalEnabled: true });
    for (const n of await notices()) expect(n).toMatchObject({ clientId: ids.acme, projectId: null });
    expect((await listDocuments(owner())).find((d) => d.id === document!.id)!.place).toEqual({
      client: `Acme ${run}`,
      project: null,
    });
  });

  it("never on a project that is not open to them, and then nothing is sent", async () => {
    const id = await waitingFrom("carol", `stray-${run}.txt`);
    for (const projectId of [ids.pOff, ids.pArchived, ids.pBeta, randomUUID()]) {
      expect(await no(sendPortalFiles(await as("carol"), { fileIds: [id], projectId }))).toBe("NOT_FOUND");
    }
    // Nor on the company, when the form does not say so.
    for (const projectId of ["", undefined, { not: "" }]) {
      expect(await no(sendPortalFiles(await as("carol"), { fileIds: [id], projectId }))).toBe("INVALID_INPUT");
    }
    expect(await theirDocuments("carol")).toEqual([]);
    expect((await objectOf(id)).status).toBe("PENDING");
    expect(await notices()).toEqual([]);
  });

  it("only what they put there themselves: not a colleague's, not another client's, not the agency's", async () => {
    const carols = await waitingFrom("carol", `mine-${run}.txt`);
    const agencys = await waitingFromTheAgency(`internal-${run}.txt`);
    for (const who of ["dan", "bo"] as const) {
      expect(await no(sendPortalFiles(await as(who), { fileIds: [carols], projectId: null }))).toBe("FILES_GONE");
    }
    // One that is not theirs takes the others along: all or none.
    expect(await no(sendPortalFiles(await as("carol"), { fileIds: [carols, agencys], projectId: null }))).toBe("FILES_GONE");
    expect(await no(sendPortalFiles(await as("carol"), { fileIds: [randomUUID()], projectId: null }))).toBe("FILES_GONE");
    expect(await f.platform.document.count({ where: { tenantId: f.tenantId } })).toBe(0);
    for (const id of [carols, agencys]) expect((await objectOf(id)).status).toBe("PENDING");
  });

  it("reads what the form posts as ids and nothing else", async () => {
    const id = await waitingFrom("carol", `plain-${run}.txt`);
    const carol = await as("carol");
    const wrong: unknown[] = [
      undefined,
      [],
      id,
      [{ not: "" }],
      ["' OR 1=1"],
      [id, id],
      Array.from({ length: FILES_AT_ONCE + 1 }, () => randomUUID()),
    ];
    for (const fileIds of wrong) expect(await no(sendPortalFiles(carol, { fileIds, projectId: null }))).toBe("INVALID_INPUT");
    expect((await objectOf(id)).status).toBe("PENDING");
  });

  it("not before every byte has come, and not a day after", async () => {
    const carol = await as("carol");
    const body = bytesOf(`half of it ${run}\n`);
    const door = await startPortalUpload(carol, describeFile(`half-${run}.txt`, body));
    expect(await no(sendPortalFiles(carol, { fileIds: [door.id], projectId: null }))).toBe("FILE_INCOMPLETE");
    await putBytes(door.url, door.headers, body);
    await f.platform.fileObject.update({
      where: { id: door.id },
      data: { createdAt: new Date(Date.now() - COMMITTED_WITHIN_MS - 1000) },
    });
    expect(await no(sendPortalFiles(carol, { fileIds: [door.id], projectId: null }))).toBe("FILES_GONE");
    await f.platform.fileObject.update({ where: { id: door.id }, data: { createdAt: new Date(Date.now() - HOUR) } });
    expect(await sendPortalFiles(carol, { fileIds: [door.id], projectId: null })).toEqual({ sent: 1 });
  });

  it("nor on one whose portal is switched off at that very moment", async () => {
    const id = await waitingFrom("carol", `late-${run}.txt`);
    const carol = await as("carol");
    const portal = (portalEnabled: boolean) => ({ where: { id: ids.pOn }, data: { portalEnabled }, select: { id: true } }) as const;
    try {
      const sending = whileHeld(
        (tx) => tx.project.update(portal(false)),
        () => sendPortalFiles(carol, { fileIds: [id], projectId: ids.pOn }),
      );
      expect(await no(sending)).toBe("NOT_FOUND");
      expect(await theirDocuments("carol")).toEqual([]);
      expect((await objectOf(id)).status).toBe("PENDING");
      expect(await notices()).toEqual([]);
    } finally {
      await f.platform.project.update(portal(true));
    }
  });

  it("two presses at once send it once, and the second is told to try again", async () => {
    const carol = await as("carol");
    const fileIds = [await waitingFrom("carol", `twice-${run}.txt`)];
    const send = () => sendPortalFiles(carol, { fileIds, projectId: ids.pOn });
    // The first press has taken the row and not finished; the second is seen waiting for it.
    const second = whileHeld(
      (tx) => tx.fileObject.updateMany({ where: { id: { in: fileIds } }, data: { status: "COMMITTED", committedAt: new Date() } }),
      send,
    );
    expect(await no(second)).toBe("REQUEST_BUSY");
    expect(await theirDocuments("carol")).toEqual([]);
    expect(await notices()).toEqual([]);
  });

  it("when somebody else's lock is held for too long, it says to try again, whichever step it was", async () => {
    const id = await waitingFrom("carol", `held-${run}.txt`);
    const carol = await as("carol");
    // One wait each and not three: they are the real ones, and long over this link.
    const once = <T>(attempt: () => Promise<T>) => attempt();
    vi.mocked(retryOnContention).mockImplementationOnce(once).mockImplementationOnce(once);
    const answers = await f.platform.$transaction(
      async (tx) => {
        await lockContactBudget(tx as unknown as TenantDb, "portal_upload", ids.carol);
        await tx.$queryRaw`SELECT id FROM file_object WHERE id = ${id} FOR UPDATE`;
        return Promise.all([
          no(startPortalUpload(carol, describeFile(`next-${run}.txt`, bytesOf("one more")))),
          no(sendPortalFiles(carol, { fileIds: [id], projectId: null })),
        ]);
      },
      { timeout: 60_000 },
    );
    expect(answers).toEqual(["REQUEST_BUSY", "REQUEST_BUSY"]);
    expect((await objectOf(id)).status).toBe("PENDING");
    expect(await sendPortalFiles(carol, { fileIds: [id], projectId: null })).toEqual({ sent: 1 });
  });

  it("pressed again after an answer that was lost, it is a yes: nothing is sent, counted or told twice", async () => {
    const carol = await as("carol");
    const first = await waitingFrom("carol", `lost-${run}.txt`);
    const send = (fileIds: readonly string[], projectId: string | null = ids.pOn) => sendPortalFiles(carol, { fileIds, projectId });
    const all = async () => [await notices(), await f.audits("portal.files_sent"), await bytesUsed()];
    await send([first]);
    const once = await all();
    expect(await send([first])).toEqual({ sent: 1 });
    expect(await theirDocuments("carol")).toHaveLength(1);
    expect(await all()).toEqual(once);
    // One chosen in between goes now, beside the one that went.
    expect(await send([first, await waitingFrom("carol", `and-one-${run}.txt`)])).toEqual({ sent: 2 });
    expect((await theirDocuments("carol")).map((d) => d.name).sort()).toEqual([`and-one-${run}.txt`, `lost-${run}.txt`]);
    // To another place it is no repetition, and a file stands in one.
    expect(await no(send([first], null))).toBe("FILES_GONE");
    expect(await theirDocuments("carol")).toHaveLength(2);
  });

  it("one that was started and never sent says nothing about them a day later, and does not keep their record", async () => {
    const [unsent, sent] = [randomUUID(), randomUUID()];
    const person = (id: string, name: string) => ({
      id,
      tenantId: f.tenantId,
      clientId: ids.acme,
      name,
      email: `cfil-${name.toLowerCase()}-${run}@test.invalid`,
      portalProfile: "CONTACT_COLLABORATOR" as const,
      portalStatus: "ACTIVE" as const,
      invitedAt: new Date("2026-09-01T09:00:00Z"),
      activatedAt: new Date("2026-09-02T09:00:00Z"),
      emailVerified: true,
    });
    await f.platform.contact.createMany({ data: [person(unsent, "Una"), person(sent, "Sam")] });
    const principal = (id: string) => synthesiseContactPrincipal(f.tenantId, { id, tenantId: f.tenantId, clientId: ids.acme });
    const upload = async (id: string, name: string) => {
      const body = bytesOf(name);
      const door = await startPortalUpload(await principal(id), describeFile(name, body));
      await putBytes(door.url, door.headers, body);
      return door.id;
    };
    const [stays, goes] = [await upload(unsent, `my divorce ${run}.txt`), await upload(sent, `sent-${run}.txt`)];
    await sendPortalFiles(await principal(sent), { fileIds: [goes], projectId: null });
    await f.platform.contact.updateMany({ where: { id: { in: [unsent, sent] } }, data: { portalStatus: "REVOKED" } });
    // What they sent is part of the client's history, and so is who did.
    expect(await no(deleteContact(owner(), sent))).toBe("CONTACT_HAS_HISTORY");
    await deleteContact(owner(), unsent);
    expect(await f.platform.contact.count({ where: { id: { in: [unsent, sent] } } })).toBe(1);

    const long = new Date(Date.now() - RELEASED_AFTER_MS - 1000);
    await f.platform.fileObject.updateMany({ where: { id: { in: [stays, goes] } }, data: { createdAt: long } });
    expect(await expirePendingUploads({ tenantId: f.tenantId })).toEqual({ expired: 1, failed: 0 });
    expect(await objectOf(stays)).toMatchObject({ status: "DELETED", originalFilename: null, createdByContactId: null });
    expect(await objectOf(goes)).toMatchObject({ status: "COMMITTED", createdByContactId: sent });
  });

  it("nothing from somebody the agency has paused, and no kind of file nobody could open safely", async () => {
    const body = bytesOf("x");
    expect(await no(startPortalUpload(await as("sue"), describeFile(`paused-${run}.txt`, body)))).toBe("FORBIDDEN");
    const carol = await as("carol");
    const file = describeFile(`page-${run}.txt`, body);
    const refused = (change: object) => no(startPortalUpload(carol, { ...file, ...change }));
    expect(await refused({ name: "page.html", contentType: "text/html" })).toBe("FILE_NOT_ACCEPTED");
    expect(await refused({ name: "setup.exe", contentType: "application/octet-stream" })).toBe("FILE_NOT_ACCEPTED");
    expect(await refused({ sizeBytes: 0 })).toBe("FILE_SIZE_REFUSED");
    expect(await refused({ sizeBytes: MAX_UPLOAD_BYTES + 1 })).toBe("FILE_SIZE_REFUSED");
    expect(await refused({ sha256: "abc" })).toBe("INVALID_INPUT");
    expect(await refused({ name: { not: "" } })).toBe("INVALID_INPUT");
    expect(await f.platform.fileObject.count({ where: { tenantId: f.tenantId } })).toBe(0);
  });

  it("no more than the hour and the day allow, each person for themselves", async () => {
    const started = (n: number, sizeBytes: number) => {
      const data = Array.from({ length: n }, () => {
        const id = randomUUID();
        return {
          id,
          tenantId: f.tenantId,
          r2Key: `${f.tenantId}/${id}`,
          sha256: sha(bytesOf(id)),
          sizeBytes: BigInt(sizeBytes),
          contentType: "text/plain",
          status: "PENDING" as const,
          createdByContactId: ids.dan,
        };
      });
      return f.platform.fileObject.createMany({ data });
    };
    const again = async (who: Person) => no(startPortalUpload(await as(who), describeFile(`more-${run}.txt`, bytesOf("more"))));
    await started(UPLOADS_PER_HOUR - 1, 5);
    expect(await again("dan")).toBe("went through");
    expect(await again("dan")).toBe("UPLOAD_RATE_LIMITED");
    expect(await again("carol")).toBe("went through");
    // An hour later the hour's are free again, and the day's bytes still count.
    const earlier = { createdAt: new Date(Date.now() - 2 * HOUR) };
    await f.platform.fileObject.updateMany({ where: { createdByContactId: ids.dan }, data: earlier });
    expect(await again("dan")).toBe("went through");
    await started(1, UPLOAD_BYTES_PER_DAY - 100);
    await f.platform.fileObject.updateMany({ where: { createdByContactId: ids.dan }, data: earlier });
    expect(await again("dan")).toBe("UPLOAD_RATE_LIMITED");
    // And so many files in a day, however small and however they are spread over it.
    await f.platform.fileObject.deleteMany({ where: { createdByContactId: ids.dan } });
    await started(UPLOADS_PER_DAY - 1, 5);
    await f.platform.fileObject.updateMany({ where: { createdByContactId: ids.dan }, data: earlier });
    expect(await again("dan")).toBe("went through");
    expect(await again("dan")).toBe("UPLOAD_RATE_LIMITED");
  });

  it("however many they send, the agency's own stay on their list", async () => {
    const ours = await agencyFile(`offer-${run}.txt`);
    // One more than are shown, every one of them newer than the agency's.
    const theirs = Array.from({ length: PORTAL_DOCUMENT_LIMIT + 1 }, (_, i) => ({ id: randomUUID(), object: randomUUID(), i }));
    await f.platform.fileObject.createMany({
      data: theirs.map(({ object }) => ({
        id: object,
        tenantId: f.tenantId,
        r2Key: `${f.tenantId}/${object}`,
        sha256: sha(bytesOf(object)),
        sizeBytes: BigInt(5),
        contentType: "text/plain",
        status: "COMMITTED" as const,
        committedAt: new Date(),
        createdByContactId: ids.dan,
      })),
    });
    await f.platform.document.createMany({
      data: theirs.map(({ id, i }) => ({
        id,
        tenantId: f.tenantId,
        clientId: ids.acme,
        name: `scan ${i}.txt`,
        visibility: "CLIENT_VISIBLE" as const,
        createdByContactId: ids.dan,
      })),
    });
    await f.platform.fileVersion.createMany({
      data: theirs.map(({ id, object }) => ({
        tenantId: f.tenantId,
        documentId: id,
        versionNumber: 1,
        fileObjectId: object,
        uploadedByContactId: ids.dan,
      })),
    });
    const list = await listPortalDocuments(await as("carol"));
    expect(list.truncated).toBe(true);
    expect(list.documents).toHaveLength(PORTAL_DOCUMENT_LIMIT + 1);
    expect(list.documents.filter((d) => d.sentBy === null).map((d) => d.id)).toEqual([ours]);
  });

  it("not into a storage that is full, whoever asks", async () => {
    const full = { limits: { maxStorageBytes: (await bytesUsed()) + 2 } };
    await f.platform.tenant.update({ where: { id: f.tenantId }, data: { entitlements: full }, select: { id: true } });
    try {
      expect(await no(startPortalUpload(await as("carol"), describeFile(`full-${run}.txt`, bytesOf("too much"))))).toBe(
        "NOT_ENTITLED",
      );
    } finally {
      await f.platform.tenant.update({ where: { id: f.tenantId }, data: { entitlements: {} }, select: { id: true } });
    }
  });
});

describe("with a request, and with a reply", () => {
  const request = async (fileIds: readonly string[], change: { title?: string; body?: string | null } = {}, who: Person = "carol") =>
    createPortalRequest(await as(who), {
      projectId: ids.pOn,
      title: `A new menu ${run}`,
      body: "As on the picture\nand in both languages",
      fileIds,
      ...change,
    });
  const requests = () => f.platform.workItem.count({ where: { tenantId: f.tenantId } });
  /** In the conversation, where the client reads it. */
  const agencySays = (itemId: string, words: string) =>
    createComment(owner(), itemId, {
      doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] },
      visibility: "CLIENT_VISIBLE",
    });

  it("a request's files hang on its task, and stand in the agency's list of requests", async () => {
    const { id } = await request([await waitingFrom("carol", `menu-${run}.txt`), await waitingFrom("carol", `logo-${run}.txt`)]);
    const documents = await theirDocuments("carol");
    expect(documents).toHaveLength(2);
    for (const d of documents) {
      expect(d).toMatchObject({ projectId: ids.pOn, attachedToType: "WORK_ITEM", attachedToId: id, visibility: "CLIENT_VISIBLE" });
    }
    const lane = await listTriage(owner(), ids.pOn);
    expect(lane.entries.find((e) => e.id === id)!.files.map((file) => file.name).sort()).toEqual([
      `logo-${run}.txt`,
      `menu-${run}.txt`,
    ]);
    // One notice for the request, and none beside it for its files.
    expect(await notices()).toEqual([]);

    // A member who may answer requests and not open files is not told that there are any.
    const manager = f.seats.manager;
    const file = await f.platform.permission.findFirstOrThrow({ where: { code: "document:view" } });
    const held = { tenantId: f.tenantId, roleId: manager.roleId, permissionId: file.id };
    await f.platform.memberProject.create({
      data: { tenantId: f.tenantId, projectId: ids.pOn, memberId: manager.memberId },
    });
    const had = await f.platform.rolePermission.deleteMany({ where: held });
    try {
      expect(had.count).toBe(1);
      const theirs = await listTriage({ tenantId: f.tenantId, actor: manager.actor }, ids.pOn);
      expect(theirs.entries.find((e) => e.id === id)!.files).toEqual([]);
    } finally {
      await f.platform.rolePermission.create({ data: held });
      await f.platform.memberProject.deleteMany({ where: { tenantId: f.tenantId } });
    }
  });

  it("a request without files goes through while the storage is away", async () => {
    vi.mocked(getStorage).mockImplementation(() => {
      throw new Error("no storage here");
    });
    try {
      const { id } = await request([]);
      expect(await f.platform.workItem.count({ where: { id } })).toBe(1);
    } finally {
      vi.mocked(getStorage).mockReset();
    }
  });

  it("a request whose file is not there is not made without it", async () => {
    expect(await no(request([await waitingFrom("carol", `there-${run}.txt`), randomUUID()]))).toBe("FILES_GONE");
    expect(await requests()).toBe(0);
    expect(await theirDocuments("carol")).toEqual([]);
  });

  it("a request pressed again after an answer that was lost is the one that was made", async () => {
    const all = async () => [
      await requests(),
      await f.platform.notification.count({ where: { tenantId: f.tenantId } }),
      (await f.audits("portal.request_created")).length,
    ];
    const first = await request([]);
    const once = await all();
    expect(await request([])).toEqual(first);
    expect(await all()).toEqual(once);
    // Other words are another request, and so is a colleague's in the same ones.
    expect((await request([], { body: null })).id).not.toBe(first.id);
    expect((await request([], {}, "dan")).id).not.toBe(first.id);
    // The newest is the one a press repeats, and only while it is fresh.
    expect((await request([])).id).not.toBe(first.id);
    const before = await requests();
    await f.platform.workItem.updateMany({
      where: { tenantId: f.tenantId, reportedByContactId: ids.carol },
      data: { createdAt: new Date(Date.now() - SAME_PRESS_MS - 1000) },
    });
    await request([]);
    expect(await requests()).toBe(before + 1);
  });

  it("with files, those say which it is: they hang on it, whatever was added since and however long ago it was", async () => {
    const picture = await waitingFrom("carol", `picture-${run}.txt`);
    const first = await request([picture]);
    const madeAt = (ago: number) =>
      f.platform.workItem.updateMany({ where: { id: first.id }, data: { createdAt: new Date(Date.now() - ago) } });
    await madeAt(2 * SAME_PRESS_MS);
    expect(await request([picture])).toEqual(first);
    expect(await notices()).toEqual([]);
    // One added before the second press goes to the same request, and the agency, which was told of the first, hears of it.
    expect(await request([picture, await waitingFrom("carol", `logo-${run}.txt`)])).toEqual(first);
    expect(await requests()).toBe(1);
    expect((await theirDocuments("carol")).map((d) => [d.name, d.attachedToId]).sort()).toEqual([
      [`logo-${run}.txt`, first.id],
      [`picture-${run}.txt`, first.id],
    ]);
    const told = await notices();
    expect(told.length).toBeGreaterThan(0);
    for (const n of told) expect(n).toMatchObject({ entityType: "WorkItem", entityId: first.id });
    // With other words it is another request, and its files are not here any more.
    expect(await no(request([picture], { title: `Something else ${run}` }))).toBe("FILES_GONE");
    // New files are, in the same words too and a moment later.
    await madeAt(0);
    expect((await request([await waitingFrom("carol", `second-${run}.txt`)])).id).not.toBe(first.id);
    expect(await requests()).toBe(2);
  });

  it("more files go on no request they can no longer see, and on none of an archived project", async () => {
    const picture = await waitingFrom("carol", `seen-${run}.txt`);
    const first = await request([picture]);
    const withMore = async () => no(request([picture, await waitingFrom("carol", `more-${randomUUID()}.txt`)]));
    const [hung] = await theirDocuments("carol");
    await changeVisibility(owner(), hung!.id, "INTERNAL", 1);
    await changeItemVisibility(owner(), first.id, "INTERNAL");
    expect(await withMore()).toBe("FILES_GONE");
    // With nothing to add it is the press that was made, and a yes.
    expect(await request([picture])).toEqual(first);

    const other = await waitingFrom("carol", `open-${run}.txt`);
    const second = await request([other], { title: `Another ${run}` });
    const archived = (archivedAt: Date | null) =>
      f.platform.project.update({ where: { id: ids.pOn }, data: { archivedAt }, select: { id: true } });
    await archived(new Date());
    try {
      const more = await waitingFrom("carol", `late-${run}.txt`);
      expect(await no(request([other, more], { title: `Another ${run}` }))).toBe("FILES_GONE");
      expect((await objectOf(more)).status).toBe("PENDING");
    } finally {
      await archived(null);
    }
    expect((await theirDocuments("carol")).map((d) => d.attachedToId).sort()).toEqual([first.id, second.id].sort());
  });

  it("a reply sends words and files, or files alone, and the agency is told once", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId } });
    const carol = await as("carol");
    const comments = () => f.platform.comment.count({ where: { tenantId: f.tenantId, subjectId: id } });

    const words = await replyWithPortalFiles(carol, id, { text: "Here it is", fileIds: [await waitingFrom("carol", `a-${run}.txt`)] });
    expect(words).toEqual({ itemId: id, filesSent: true });
    expect(await comments()).toBe(1);
    // The words' own notice is the one.
    expect(await notices()).toEqual([]);
    expect(await f.platform.notification.count({ where: { tenantId: f.tenantId } })).toBeGreaterThan(0);

    await replyWithPortalFiles(carol, id, { text: "  ", fileIds: [await waitingFrom("carol", `b-${run}.txt`)] });
    expect(await comments()).toBe(1);
    const told = await notices();
    expect(told.length).toBeGreaterThan(0);
    for (const n of told) expect(n).toMatchObject({ entityType: "WorkItem", entityId: id, projectId: ids.pOn });

    const attached = await theirDocuments("carol");
    expect(attached.map((d) => d.attachedToId)).toEqual([id, id]);
    const onTask = await listPortalDocuments(await as("dan"), { taskId: id });
    expect(onTask.documents.map((d) => d.name).sort()).toEqual([`a-${run}.txt`, `b-${run}.txt`]);

    // More the same day are the same unread line, and the next day's one more.
    const oneMore = async (name: string) =>
      replyWithPortalFiles(carol, id, { text: null, fileIds: [await waitingFrom("carol", `${name}-${run}.txt`)] });
    await oneMore("c");
    expect(await notices()).toHaveLength(told.length);
    await aDayAgo(told);
    await oneMore("d");
    expect(await notices()).toHaveLength(2 * told.length);
  });

  it("a reply pressed again after an answer that was lost says it once, and sends it once", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const reply = { text: "Here it is", fileIds: [await waitingFrom("carol", `once-${run}.txt`)] };
    const all = async () => [
      await f.platform.comment.count({ where: { tenantId: f.tenantId, subjectId: id } }),
      (await theirDocuments("carol")).length,
      await f.platform.notification.count({ where: { tenantId: f.tenantId } }),
    ];
    await replyWithPortalFiles(carol, id, reply);
    const once = await all();
    expect(once.slice(0, 2)).toEqual([1, 1]);
    expect(await replyWithPortalFiles(carol, id, reply)).toEqual({ itemId: id, filesSent: true });
    expect(await all()).toEqual(once);
    // On another task the same file is not there to send.
    const other = await request([], { title: `Another ${run}` });
    await triageItem(owner(), other.id, { verb: "ACCEPT" });
    expect(await no(replyWithPortalFiles(carol, other.id, reply))).toBe("FILES_GONE");
  });

  it("a reply in the same words with another file: said once, and the agency hears of the file", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const oneMore = async (name: string) =>
      replyWithPortalFiles(carol, id, { text: "Here is one more", fileIds: [await waitingFrom("carol", `${name}-${run}.txt`)] });
    await oneMore("front");
    expect(await notices()).toEqual([]);
    expect(await oneMore("back")).toEqual({ itemId: id, filesSent: true });
    expect(await f.platform.comment.count({ where: { tenantId: f.tenantId, subjectId: id } })).toBe(1);
    expect(await theirDocuments("carol")).toHaveLength(2);
    const told = await notices();
    expect(told.length).toBeGreaterThan(0);
    for (const n of told) expect(n).toMatchObject({ entityType: "WorkItem", entityId: id });
  });

  it("pressed again once somebody has answered, or hours later, the files say which words they went with", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const reply = { text: "Here it is", fileIds: [await waitingFrom("carol", `answered-${run}.txt`)] };
    const theirs = { tenantId: f.tenantId, subjectId: id, authorContactId: ids.carol };
    await replyWithPortalFiles(carol, id, reply);
    await agencySays(id, "Thanks!");
    expect(await replyWithPortalFiles(carol, id, reply)).toEqual({ itemId: id, filesSent: true });
    const earlier = { createdAt: new Date(Date.now() - 3 * SAME_PRESS_MS) };
    await f.platform.comment.updateMany({ where: theirs, data: earlier });
    await f.platform.document.updateMany({ where: { tenantId: f.tenantId, createdByContactId: ids.carol }, data: earlier });
    expect(await replyWithPortalFiles(carol, id, reply)).toEqual({ itemId: id, filesSent: true });
    expect(await f.platform.comment.count({ where: theirs })).toBe(1);
    // Other words with it are new, and so are the same ones by themselves: they are an answer by now.
    await replyWithPortalFiles(carol, id, { ...reply, text: "And here is what it is for" });
    await createPortalComment(carol, id, reply.text);
    expect(await f.platform.comment.count({ where: theirs })).toBe(3);
    // Files that went without a word know none, though the same one was said long before them.
    await f.platform.comment.updateMany({ where: theirs, data: earlier });
    const alone = [await waitingFrom("carol", `alone-${run}.txt`)];
    await replyWithPortalFiles(carol, id, { text: "", fileIds: alone });
    await replyWithPortalFiles(carol, id, { text: reply.text, fileIds: alone });
    expect(await f.platform.comment.count({ where: theirs })).toBe(4);
    // Said after them, they are theirs from then on.
    await agencySays(id, "And thanks for this one");
    await replyWithPortalFiles(carol, id, { text: reply.text, fileIds: alone });
    expect(await f.platform.comment.count({ where: theirs })).toBe(4);
    // Nor does the same word to something else: said before them, but answered before them too.
    const second = [await waitingFrom("carol", `second-${run}.txt`)];
    await createPortalComment(carol, id, "Yes");
    await agencySays(id, "And the other one?");
    await replyWithPortalFiles(carol, id, { text: "", fileIds: second });
    await replyWithPortalFiles(carol, id, { text: "Yes", fileIds: second });
    expect(await f.platform.comment.count({ where: { ...theirs, bodyText: "Yes" } })).toBe(2);
    // Said minutes before files that went alone, it was not said with them: this one answers what was asked since.
    const third = [await waitingFrom("carol", `third-${run}.txt`)];
    await f.platform.comment.updateMany({ where: { tenantId: f.tenantId, subjectId: id }, data: earlier });
    const { id: said } = await createPortalComment(carol, id, "Fine");
    const minutesAgo = { createdAt: new Date(Date.now() - 2 * ONE_PRESS_MS) };
    await f.platform.comment.updateMany({ where: { id: said }, data: minutesAgo });
    await replyWithPortalFiles(carol, id, { text: "", fileIds: third });
    await agencySays(id, "Shall we publish on Monday?");
    await replyWithPortalFiles(carol, id, { text: "Fine", fileIds: third });
    expect(await f.platform.comment.count({ where: { ...theirs, bodyText: "Fine" } })).toBe(2);
    // A colleague's word beside them is the colleague's, the very same one too.
    const beside = [await waitingFrom("carol", `beside-${run}.txt`)];
    await replyWithPortalFiles(carol, id, { text: "", fileIds: beside });
    await createPortalComment(await as("dan"), id, "This one too");
    await replyWithPortalFiles(carol, id, { text: "This one too", fileIds: beside });
    expect(await f.platform.comment.count({ where: { ...theirs, bodyText: "This one too" } })).toBe(1);
  });

  it("files of several presses each know their own words", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const [front, back] = [await waitingFrom("carol", `front-${run}.txt`), await waitingFrom("carol", `back-${run}.txt`)];
    // The front went alone, half an hour before the words and the back.
    await replyWithPortalFiles(carol, id, { text: "", fileIds: [front] });
    await f.platform.document.updateMany({
      where: { tenantId: f.tenantId, createdByContactId: ids.carol },
      data: { createdAt: new Date(Date.now() - 3 * SAME_PRESS_MS) },
    });
    const both = { text: "Here they are", fileIds: [front, back] };
    await replyWithPortalFiles(carol, id, both);
    await agencySays(id, "Thanks!");
    expect(await replyWithPortalFiles(carol, id, both)).toEqual({ itemId: id, filesSent: true });
    expect(await f.platform.comment.count({ where: { tenantId: f.tenantId, subjectId: id, authorContactId: ids.carol } })).toBe(1);
    expect(await theirDocuments("carol")).toHaveLength(2);
  });

  it("one sending is one notice, whichever of the two is left to give it", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const wordsTold = () => f.platform.notification.count({ where: { tenantId: f.tenantId, kind: "work_item.client_commented" } });
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // The server goes away between the words and their notice, and the same is sent again.
      vi.mocked(announcePortalComment).mockRejectedValueOnce(new Error("gone"));
      const reply = { text: "Here it is", fileIds: [await waitingFrom("carol", `told-${run}.txt`)] };
      await createPortalComment(carol, id, reply.text);
      expect(await wordsTold()).toBe(0);
      expect(await replyWithPortalFiles(carol, id, reply)).toEqual({ itemId: id, filesSent: true });
      expect(await wordsTold()).toBeGreaterThan(0);
      expect(await notices()).toEqual([]);
      // The words' own does not get through, and the files are there to be told of.
      vi.mocked(announcePortalComment).mockRejectedValueOnce(new Error("gone"));
      const more = { text: "And one more", fileIds: [await waitingFrom("carol", `more-${run}.txt`)] };
      expect(await replyWithPortalFiles(carol, id, more)).toEqual({ itemId: id, filesSent: true });
      expect((await notices()).length).toBeGreaterThan(0);
      expect(said).toHaveBeenCalledTimes(2);
    } finally {
      said.mockRestore();
    }
  });

  it("files alone are part of the conversation: with Work closed there is none", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const fileIds = [await waitingFrom("carol", `closed-${run}.txt`)];
    // What is open is read once for a request, with who is asking.
    const send = async () => replyWithPortalFiles(await as("carol"), id, { text: "", fileIds });
    await setModuleEnabled(owner(), "work", false);
    try {
      expect(await no(send())).toBe("DISABLED_BY_TENANT");
    } finally {
      await setModuleEnabled(owner(), "work", true);
    }
    expect((await objectOf(fileIds[0]!)).status).toBe("PENDING");
    expect(await send()).toEqual({ itemId: id, filesSent: true });
  });

  it("when the task goes between the words and the files, the words stand and the page is told", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const carol = await as("carol");
    const fileIds = [await waitingFrom("carol", `between-${run}.txt`)];
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // The word of the comment goes out when the comment is written and no file is yet.
      vi.mocked(announcePortalComment).mockImplementationOnce(async () => {
        await f.platform.workItem.update({ where: { id }, data: { deletedAt: new Date() }, select: { id: true } });
        return true;
      });
      const sent = await replyWithPortalFiles(carol, id, { text: "Here it is", fileIds });
      expect(sent).toEqual({ itemId: id, filesSent: false });
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
    expect(await f.platform.comment.count({ where: { tenantId: f.tenantId, subjectId: id } })).toBe(1);
    expect(await theirDocuments("carol")).toEqual([]);
    expect((await objectOf(fileIds[0]!)).status).toBe("PENDING");
  });

  it("not on a task they cannot see", async () => {
    const { id } = await request([]);
    await triageItem(owner(), id, { verb: "ACCEPT" });
    const fileIds = [await waitingFrom("carol", `hidden-${run}.txt`)];
    await f.platform.workItem.update({ where: { id }, data: { visibility: "INTERNAL" }, select: { id: true } });
    expect(await no(replyWithPortalFiles(await as("carol"), id, { text: "Hello?", fileIds }))).toBe("NOT_FOUND");
    expect(await no(replyWithPortalFiles(await as("bo"), id, { text: "", fileIds }))).toBe("NOT_FOUND");
    expect(await f.platform.comment.count({ where: { tenantId: f.tenantId } })).toBe(0);
    expect(await theirDocuments("carol")).toEqual([]);
  });
});

describe("a new version from the agency", () => {
  const seen = (version: number, visibility: "INTERNAL" | "CLIENT_VISIBLE" = "CLIENT_VISIBLE") => ({ visibility, version });
  /** Somebody else's version, put there while the member still looks at the page. */
  const anotherVersion = async (tx: Pick<typeof f.platform, "document" | "fileVersion" | "fileObject">, documentId: string) => {
    const id = randomUUID();
    await tx.document.update({ where: { id: documentId }, data: { updatedAt: new Date() }, select: { id: true } });
    await tx.fileObject.create({
      data: {
        id,
        tenantId: f.tenantId,
        r2Key: `${f.tenantId}/${id}`,
        sha256: sha(bytesOf(id)),
        sizeBytes: BigInt(5),
        contentType: "text/plain",
        status: "COMMITTED",
        committedAt: new Date(),
      },
    });
    await tx.fileVersion.create({ data: { tenantId: f.tenantId, documentId, versionNumber: 2, fileObjectId: id } });
  };

  it("of a file the client sent: the agency's from then on, and news to the client", async () => {
    await sendPortalFiles(await as("carol"), { fileIds: [await waitingFrom("carol", `text-${run}.txt`)], projectId: ids.pOn });
    const [document] = await theirDocuments("carol");
    const fileObjectId = await waitingFromTheAgency(`text corrected ${run}.txt`);
    expect(await addVersion(owner(), { documentId: document!.id, fileObjectId, seen: seen(1) })).toEqual({
      versionNumber: 2,
      name: `text-${run}.txt`,
      askTakenBack: false,
    });
    const [listed] = await listDocuments(owner(), { projectId: ids.pOn });
    // It keeps its name, whatever the new one was called on the member's computer.
    expect(listed).toMatchObject({ id: document!.id, name: `text-${run}.txt`, latestVersion: 2, sentBy: null });
    const [shown] = (await listPortalDocuments(await as("dan"))).documents;
    expect(shown).toMatchObject({ version: { number: 2 }, sentBy: null });
    expect(shown!.cameAt).not.toBeNull();
    const [added] = (await f.audits("document.version_added")).filter((a) => a.targetId === document!.id);
    expect(added!.metadata).toMatchObject({ versionNumber: 2, fileObjectId, visibility: "CLIENT_VISIBLE", projectId: ids.pOn });
  });

  it("takes the new one's ending, or no program would open it", async () => {
    const id = await agencyFile(`offer-${run}.txt`);
    const body = bytesOf("%PDF-1.7");
    const door = await createUpload(owner(), { ...describeFile("Final.PDF", body), contentType: "application/pdf" });
    await putBytes(door.uploadUrl, door.headers, body);
    const added = await addVersion(owner(), { documentId: id, fileObjectId: door.fileObjectId, seen: seen(1) });
    expect(added.name).toBe(`offer-${run}.pdf`);
    expect((await listDocuments(owner())).find((d) => d.id === id)!.name).toBe(`offer-${run}.pdf`);
    const [renamed] = (await f.audits("document.renamed")).filter((a) => a.targetId === id);
    expect(renamed!.metadata).toMatchObject({ from: `offer-${run}.txt`, to: `offer-${run}.pdf` });
  });

  it("not on a file that is no longer what the page said, and then nothing is counted", async () => {
    const id = await agencyFile(`plan-${run}.txt`);
    const used = await bytesUsed();
    const fileObjectId = await waitingFromTheAgency(`plan 2 ${run}.txt`);
    // Private when they looked, shared since: it would go straight to the client.
    expect(await no(addVersion(owner(), { documentId: id, fileObjectId, seen: seen(1, "INTERNAL") }))).toBe("FILE_CHANGED");
    // The same press again after its answer was lost on the way.
    expect(await no(addVersion(owner(), { documentId: id, fileObjectId, seen: seen(0) }))).toBe("FILE_CHANGED");
    expect(await versionsOf(id)).toBe(1);
    expect((await objectOf(fileObjectId)).status).toBe("PENDING");
    expect(await bytesUsed()).toBe(used);
    expect(await addVersion(owner(), { documentId: id, fileObjectId, seen: seen(1) })).toMatchObject({ versionNumber: 2 });
  });

  it("says when it took a question to the client back with it: a colleague may have asked since the page was opened", async () => {
    const id = await agencyFile(`logo-${run}.txt`, { projectId: ids.pOn }, "CLIENT_VISIBLE", "DELIVERABLE");
    await requestDocumentSignoff(owner(), id, { version: 1, answeredAt: null });
    const next = async (version: number) =>
      addVersion(owner(), { documentId: id, fileObjectId: await waitingFromTheAgency(`logo ${version} ${run}.txt`), seen: seen(version) });
    expect(await next(1)).toMatchObject({ versionNumber: 2, askTakenBack: true });
    expect(await next(2)).toMatchObject({ versionNumber: 3, askTakenBack: false });
  });

  it("of two at the same moment the second is told", async () => {
    const id = await agencyFile(`race-${run}.txt`);
    const fileObjectId = await waitingFromTheAgency(`race 2 ${run}.txt`);
    const second = whileHeld(
      (tx) => anotherVersion(tx, id),
      () => addVersion(owner(), { documentId: id, fileObjectId, seen: seen(1) }),
    );
    expect(await no(second)).toBe("FILE_CHANGED");
    expect(await versionsOf(id)).toBe(2);
  });

  it("a file is not shared with a version on it that the member has not seen", async () => {
    const id = await agencyFile(`draft-${run}.txt`, { projectId: ids.pOn }, "INTERNAL");
    const sharing = whileHeld(
      (tx) => anotherVersion(tx, id),
      () => changeVisibility(owner(), id, "CLIENT_VISIBLE", 1),
    );
    expect(await no(sharing)).toBe("FILE_CHANGED");
    const visibility = async () => (await f.platform.document.findUniqueOrThrow({ where: { id } })).visibility;
    expect(await visibility()).toBe("INTERNAL");
    await changeVisibility(owner(), id, "CLIENT_VISIBLE", 2);
    expect(await visibility()).toBe("CLIENT_VISIBLE");
    // Hiding one never waits for a look at it.
    await changeVisibility(owner(), id, "INTERNAL");
    expect(await visibility()).toBe("INTERNAL");
  });

  it("not on an archived project, and a file of the team's own belongs to nobody", async () => {
    const id = await agencyFile(`old-${run}.txt`, { projectId: ids.pArchived }, "INTERNAL");
    const fileObjectId = await waitingFromTheAgency(`old 2 ${run}.txt`);
    expect(await no(addVersion(owner(), { documentId: id, fileObjectId, seen: seen(1, "INTERNAL") }))).toBe("ARCHIVED");
    const own = await agencyFile(`own-${run}.txt`, {}, "INTERNAL");
    const listed = await listDocuments(owner());
    expect(listed.find((d) => d.id === id)!.archived).toBe(true);
    expect(listed.find((d) => d.id === own)!).toMatchObject({ archived: false, place: null });
  });

  it("nor for a client that is archived, who is asked nothing either", async () => {
    const id = await agencyFile(`beta-${run}.txt`, { projectId: ids.pBeta }, "CLIENT_VISIBLE", "DELIVERABLE");
    const fileObjectId = await waitingFromTheAgency(`beta 2 ${run}.txt`);
    const status = (to: "ACTIVE" | "ARCHIVED") => ({ where: { id: ids.beta }, data: { status: to }, select: { id: true } });
    await f.platform.client.update(status("ARCHIVED"));
    try {
      expect(await no(addVersion(owner(), { documentId: id, fileObjectId, seen: seen(1) }))).toBe("ARCHIVED");
      expect(await no(requestDocumentSignoff(owner(), id, { version: 1, answeredAt: null }))).toBe("ARCHIVED");
      expect((await listDocuments(owner())).find((d) => d.id === id)!.archived).toBe(true);
    } finally {
      await f.platform.client.update(status("ACTIVE"));
    }
    expect(await versionsOf(id)).toBe(1);
  });

  it("whose a file is stands in the list of all of them by the names this member may see, and in no other list", async () => {
    const id = await agencyFile(`whose-${run}.txt`);
    const manager = f.seats.manager;
    const named = async (filter?: { projectId: string }) =>
      (await listDocuments({ tenantId: f.tenantId, actor: manager.actor }, filter)).find((d) => d.id === id)!.place;
    const project = expect.objectContaining({ name: `Site ${run}` });
    await f.platform.memberProject.create({ data: { tenantId: f.tenantId, projectId: ids.pOn, memberId: manager.memberId } });
    const codes = await f.platform.permission.findMany({ where: { code: { in: ["client:view", "project:view"] } } });
    const held = codes.map((c) => ({ tenantId: f.tenantId, roleId: manager.roleId, permissionId: c.id }));
    const without = async (code: string) => {
      const taken = held[codes.findIndex((c) => c.code === code)]!;
      expect((await f.platform.rolePermission.deleteMany({ where: taken })).count).toBe(1);
      try {
        return await named();
      } finally {
        await f.platform.rolePermission.create({ data: taken });
      }
    };
    try {
      expect(await named()).toEqual({ client: `Acme ${run}`, project });
      expect(await without("client:view")).toEqual({ client: null, project });
      expect(await without("project:view")).toEqual({ client: `Acme ${run}`, project: null });
      expect(await named({ projectId: ids.pOn })).toBeNull();
    } finally {
      await f.platform.memberProject.deleteMany({ where: { tenantId: f.tenantId } });
    }
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { changeVisibility } from "@/documents/service";
import { enqueueClientNews } from "@/jobs/client-news";
import { drainOutbox } from "@/jobs/outbox";
import { localClock, localDateString, localTimeInstant } from "@/lib/duration";
import { addDays } from "@/lib/week";
import { setTransport, type MailMessage, type MailTransport } from "@/mailer";
import { actorFor, setupTenant, whileHeld } from "@/members/dbtest-fixture";
import { assignItem, assignItemToContact, moveItem, setCommentVisibility, setUpdateVisibility, triageItem } from "@/modules/work";
import { createPortalRequest } from "@/modules/work/portal-writes";
import { synthesiseContactPrincipal } from "@/portal";
import { countClientNews } from "@/portal/day-news";
import { MAIL_PREF_KEYS, TIMEZONES, type Timezone } from "@/preferences/config";

import { CONTACT_DIGEST_MAIL } from "./client-digest";
import { readClientMailChoice, setClientMail } from "./client-mail-choice";
import { clientMailToken } from "./client-mail-token";
import { CLIENT_NEWS_COUNTS, CLIENT_NEWS_MAIL, CLIENT_NEWS_TOLD, clientNewsKey, isNewsHour, type ClientNewsCounts } from "./client-news";

/**
 * THE CLIENT'S MAIL OF THE SAME DAY against the real database (slice 152; founder
 * decision C119 (c)): what it counts for each person, who is owed one and when,
 * what the outbox sends, what stops it, and the moments the database keeps
 * for it. Every job and drain here is held to THIS tenant; `runClientNews` goes
 * over every workspace of the database, so no test calls it.
 *
 * The two promises, by name: nobody is told of what their own portal would not
 * show them (INTERNAL, a project whose portal is off, another client's), and one
 * thing is told of once.
 *
 * THE CLOCK. The job writes to clients between 07:00 and 21:00 on the workspace's
 * clock, and this suite runs at any hour: the workspace is put in a zone where it is
 * the middle of the day now. Everything the agency "did" is planted in the past, and
 * the job is run at the real moment, because the outbox sends by the real clock.
 */

// The real thing; one test makes it slow.
vi.mock("@/portal/day-news", async (original) => {
  const real = await original<typeof import("@/portal/day-news")>();
  return { ...real, countClientNews: vi.fn(real.countClientNews) };
});

const run = randomUUID().slice(0, 8);
const MINUTE = 60_000;
/** One clock for the file: every fact and every run of the job is stated from it. */
const NOW = new Date();
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * MINUTE);
const later = (minutes: number): Date => new Date(NOW.getTime() + minutes * MINUTE);

const zoneWhere = (is: (clock: string) => boolean): Timezone => TIMEZONES.find((z) => is(localClock(NOW, z)))!;
/**
 * After the last hour a Monday's summary may be made in, and three hours clear of
 * the evening, so that a run two hours from now is still in the day.
 */
const DAY = zoneWhere((clock) => clock >= "11:00" && clock < "18:00");
const NIGHT = zoneWhere((clock) => clock >= "21:30" || clock < "05:00");

const NONE = Object.fromEntries(CLIENT_NEWS_COUNTS.map((k) => [k, 0])) as ClientNewsCounts;

let f: Awaited<ReturnType<typeof setupTenant>>;
let agency = "";
let restoreTransport: MailTransport | null = null;
const sent: (MailMessage & { from: string })[] = [];

const ids = {
  acme: randomUUID(),
  beta: randomUUID(),
  gone: randomUUID(),
  /** A client with something new, none of it theirs to see. */
  quiet: randomUUID(),
  pOn: randomUUID(),
  pOff: randomUUID(),
  pBeta: randomUUID(),
  pGone: randomUUID(),
  pQuiet: randomUUID(),
  /** The quiet client's other project, whose portal is off. */
  pShut: randomUUID(),
  /** Acme's main contact. */
  anna: randomUUID(),
  /** Acme, a helper (collaborator): is asked to approve nothing. */
  carl: randomUUID(),
  /** Acme's too, and paused. */
  sue: randomUUID(),
  /** Acme's too, and came in only now: what was done before that is not news to them. */
  nils: randomUUID(),
  /** Acme's too, never given access. */
  nell: randomUUID(),
  /** Beta's main contact, who reads Swedish. */
  bo: randomUUID(),
  /** The main contact of a client the agency has archived. */
  gus: randomUUID(),
  /** The quiet client's. */
  quinn: randomUUID(),
};
type Person = "anna" | "carl" | "sue" | "nils" | "nell" | "bo" | "gus" | "quinn";
const PEOPLE: readonly Person[] = ["anna", "carl", "sue", "nils", "nell", "bo", "gus", "quinn"];
const NAMES = { acme: `Acme ${run}`, beta: `Beta ${run}`, project: `Site ${run}`, task: `Shared task ${run}`, file: `Plan ${run}` };
const emailOf = (who: Person): string => `cnews-${who}-${run}@test.invalid`;
const states: Record<string, string> = {};
let nextNumber = 1;
let seq = 1;

type Shown = "INTERNAL" | "CLIENT_VISIBLE";
/** Where a planted thing stands, unless it says otherwise: on Acme's project whose portal is on. */
type Where = { readonly clientId?: string; readonly projectId?: string; readonly visibility?: Shown };
const placed = (at: Where) => ({
  tenantId: f.tenantId,
  clientId: at.clientId ?? ids.acme,
  projectId: at.projectId ?? ids.pOn,
  visibility: at.visibility ?? ("CLIENT_VISIBLE" as const),
});

/**
 * Written as a repair is: the database keeps the moments this mail goes by
 * and puts its own clock in them, but for whoever says so under this switch.
 */
async function planted(write: (tx: Parameters<Parameters<typeof f.platform.$transaction>[0]>[0]) => Promise<unknown>): Promise<void> {
  await f.platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.work_maintenance', 'on', true)`;
    await write(tx);
  });
}

async function task(
  at: Where & {
    readonly category?: "TODO" | "DONE" | "CANCELLED";
    readonly kind?: "TASK" | "REQUEST";
    readonly for?: string;
    readonly askedAt?: Date;
    readonly answeredAt?: Date;
    readonly completedAt?: Date;
  } = {},
): Promise<string> {
  const id = randomUUID();
  const where = placed(at);
  const category = at.category ?? "TODO";
  const no = category === "CANCELLED";
  await planted((tx) =>
    tx.workItem.create({
      data: {
        id,
        ...where,
        number: nextNumber++,
        title: `${NAMES.task} ${nextNumber}`,
        stateId: states[`${where.projectId}:${category}`]!,
        stateCategory: category,
        kind: at.kind ?? "TASK",
        rootId: id,
        rank: `Zz${id.replace(/-/g, "")}1`,
        assigneeContactId: at.for ?? null,
        contactAskedAt: at.askedAt ?? null,
        requestAnsweredAt: at.answeredAt ?? null,
        acceptedAt: at.kind === "REQUEST" && !no ? ago(3000) : null,
        ...(no ? { triageStatus: "DECLINED" as const, triageReason: `No ${run}` } : {}),
        completedAt: at.completedAt ?? null,
      },
    }),
  );
  return id;
}

/** Kept to the team until `sharedAt`, where that is given. */
type Shared = Where & { readonly sharedAt?: Date };

async function agencyComment(taskId: string, at: Date, where: Shared = {}): Promise<string> {
  const { id } = await f.platform.comment.create({
    data: {
      ...placed(where),
      subjectType: "WORK_ITEM",
      subjectId: taskId,
      authorMemberId: f.seats.owner.memberId,
      body: { type: "doc", content: [] },
      bodyText: "reply",
      createdAt: at,
    },
    select: { id: true },
  });
  const { sharedAt } = where;
  if (sharedAt) await planted((tx) => tx.comment.update({ where: { id }, data: { sharedAt }, select: { id: true } }));
  return id;
}

async function update(at: Date, where: Shared = {}): Promise<string> {
  const id = randomUUID();
  // Its moment goes in with it: once an update is published, not even a repair rewrites one (`UPDATE_IMMUTABLE`).
  await planted((tx) =>
    tx.projectUpdate.create({
      data: {
        id,
        ...placed(where),
        seq: seq++,
        health: "ON_TRACK",
        body: { sections: [] },
        bodyText: "update",
        portalSnapshot: { version: 1 },
        status: "PUBLISHED",
        authorMemberId: f.seats.owner.memberId,
        publishedAt: at,
        publishedByMemberId: f.seats.owner.memberId,
        sharedAt: where.sharedAt ?? null,
      },
    }),
  );
  return id;
}

async function bytes(at: Date): Promise<string> {
  const id = randomUUID();
  await f.platform.fileObject.create({
    data: {
      id,
      tenantId: f.tenantId,
      r2Key: `${f.tenantId}/${id}`,
      sha256: id.replace(/-/g, "").padEnd(64, "0"),
      sizeBytes: BigInt(5),
      contentType: "text/plain",
      status: "COMMITTED",
      committedAt: at,
    },
  });
  return id;
}

/** A file whose first version came at `uploadedAt`, shown to the client at `sharedAt`; sent by one of theirs where `from` says who. */
async function file(input: Where & { readonly uploadedAt: Date; readonly sharedAt?: Date; readonly from?: Person }): Promise<string> {
  const where = placed(input);
  const [id, objectId] = [randomUUID(), await bytes(input.uploadedAt)];
  const from = input.from ? ids[input.from] : null;
  await planted((tx) =>
    tx.document.create({
      data: {
        id,
        ...where,
        name: `${NAMES.file} ${id.slice(0, 6)}.pdf`,
        sharedAt: input.sharedAt ?? null,
        createdByContactId: from,
        versions: {
          create: { versionNumber: 1, fileObjectId: objectId, createdAt: input.uploadedAt, uploadedByContactId: from },
        },
      },
    }),
  );
  return id;
}

/** The agency's own version of it, put there later. */
async function ourVersion(documentId: string, at: Date): Promise<void> {
  const data = { tenantId: f.tenantId, documentId, versionNumber: 2, fileObjectId: await bytes(at), createdAt: at };
  await f.platform.fileVersion.create({ data, select: { id: true } });
}

async function approvalAsked(at: Date, where: Where = {}): Promise<string> {
  // A version has no visibility of its own: asking is what shows it.
  const { tenantId, clientId, projectId } = placed(where);
  const { id } = await f.platform.projectVersion.create({
    data: { tenantId, clientId, projectId, version: `v.${randomUUID().slice(0, 6)}`, status: "DRAFT", approvalStatus: "PENDING", approvalRequestedAt: at },
    select: { id: true },
  });
  return id;
}

/** Everything the agency did, gone again: each test says for itself what happened. */
async function nothingHappened(): Promise<void> {
  const db = f.platform;
  await db.comment.deleteMany({ where: { tenantId: f.tenantId } });
  // A published update is immutable outside the maintenance switch (`UPDATE_IMMUTABLE`).
  await planted((tx) => tx.projectUpdate.deleteMany({ where: { tenantId: f.tenantId } }));
  await db.projectVersion.deleteMany({ where: { tenantId: f.tenantId } });
  await db.fileVersion.deleteMany({ where: { tenantId: f.tenantId } });
  await db.document.deleteMany({ where: { tenantId: f.tenantId } });
  await db.fileObject.deleteMany({ where: { tenantId: f.tenantId } });
  await db.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItemActivity.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId } });
}

const principalOf = (who: Person, clientId = ids.acme) =>
  synthesiseContactPrincipal(f.tenantId, { id: ids[who], tenantId: f.tenantId, clientId });

const mails = () =>
  f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId, kind: CLIENT_NEWS_MAIL }, orderBy: [{ createdAt: "asc" }] });
/** Whose they are, by name, in the order of the alphabet. */
const whose = async (): Promise<string[]> =>
  (await mails()).map((m) => PEOPLE.find((p) => ids[p] === m.receiverId) ?? "nobody").sort();
/** Monday's summary, as its job and the outbox leave it in the queue. One that waits is never claimed here: these tests are about the other mail. */
const summary = (who: Person, at: Date, status: "QUEUED" | "SENDING" | "FAILED" | "SENT" | "SKIPPED", lastError: string | null = null) =>
  f.platform.emailOutbox.create({
    data: {
      tenantId: f.tenantId,
      idempotencyKey: `digest:contact:${ids[who]}:${run}`,
      receiverType: "CONTACT",
      receiverId: ids[who],
      toEmail: emailOf(who),
      kind: CONTACT_DIGEST_MAIL,
      locale: "en",
      status,
      lastError,
      createdAt: at,
      sendAfter: later(60),
      lockedAt: status === "SENDING" ? new Date() : null,
    },
    select: { id: true },
  });
/** On the last Monday there was, on the workspace's clock. */
const onMonday = (clock: string): Date => {
  const today = localDateString(NOW, DAY);
  return localTimeInstant(addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)), clock, DAY);
};
/** What was sent has gone: the next one may be made. */
const allSent = () =>
  f.platform.emailOutbox.updateMany({ where: { tenantId: f.tenantId }, data: { status: "SENT", sentAt: NOW } });
const switchOff = (key: string) => f.platform.tenantPreference.create({ data: { tenantId: f.tenantId, key, value: false } });
const setZone = (zone: string) =>
  f.platform.tenantPreference.upsert({
    where: { tenantId_key: { tenantId: f.tenantId, key: "ui.timezone" } },
    create: { tenantId: f.tenantId, key: "ui.timezone", value: zone },
    update: { value: zone },
  });

beforeAll(async () => {
  f = await setupTenant("cnews");
  agency = (await f.platform.tenant.update({ where: { id: f.tenantId }, data: { defaultLocale: "en" }, select: { name: true } })).name;
  restoreTransport = setTransport(async (msg) => {
    sent.push(msg);
  });
  const db = f.platform;
  const up = run.slice(0, 2).toUpperCase();
  await db.client.createMany({
    data: [
      { id: ids.acme, tenantId: f.tenantId, name: NAMES.acme },
      { id: ids.beta, tenantId: f.tenantId, name: NAMES.beta },
      { id: ids.gone, tenantId: f.tenantId, name: `Gone ${run}`, status: "ARCHIVED", archivedAt: ago(5000) },
      { id: ids.quiet, tenantId: f.tenantId, name: `Quiet ${run}` },
    ],
  });
  const project = (id: string, clientId: string, key: string, name: string, portalEnabled = true) => ({
    id,
    tenantId: f.tenantId,
    clientId,
    key: `${key}${up}`,
    name,
    portalEnabled,
  });
  await db.project.createMany({
    data: [
      project(ids.pOn, ids.acme, "CNA", NAMES.project),
      project(ids.pOff, ids.acme, "CNB", `Off ${run}`, false),
      project(ids.pBeta, ids.beta, "CNC", `Beta site ${run}`),
      project(ids.pGone, ids.gone, "CND", `Gone site ${run}`),
      project(ids.pQuiet, ids.quiet, "CNE", `Quiet site ${run}`),
      project(ids.pShut, ids.quiet, "CNF", `Shut site ${run}`, false),
    ],
  });
  for (const projectId of [ids.pOn, ids.pOff, ids.pBeta, ids.pGone, ids.pQuiet, ids.pShut]) {
    let rank = 0;
    for (const category of ["BACKLOG", "TODO", "IN_PROGRESS", "DONE", "CANCELLED", "TRIAGE"] as const) {
      const id = randomUUID();
      states[`${projectId}:${category}`] = id;
      await db.workflowState.create({
        data: {
          id,
          tenantId: f.tenantId,
          projectId,
          name: `${category}-${run}`,
          category,
          rank: `a${(rank++).toString().padStart(4, "0")}`,
          isDefault: category === "BACKLOG",
        },
      });
    }
  }
  const person = (
    who: Person,
    clientId: string,
    extra: { portalProfile?: "CONTACT_PRIMARY" | "CONTACT_COLLABORATOR"; portalStatus?: "ACTIVE" | "SUSPENDED" | "NO_ACCESS"; locale?: string } = {},
  ) => ({
    id: ids[who],
    tenantId: f.tenantId,
    clientId,
    name: who,
    email: emailOf(who),
    portalProfile: extra.portalProfile ?? ("CONTACT_PRIMARY" as const),
    portalStatus: extra.portalStatus ?? ("ACTIVE" as const),
    invitedAt: extra.portalStatus === "NO_ACCESS" ? null : new Date("2026-09-01T09:00:00Z"),
    activatedAt: extra.portalStatus === "NO_ACCESS" ? null : new Date("2026-09-02T09:00:00Z"),
    locale: extra.locale ?? null,
    emailVerified: true,
  });
  await db.contact.createMany({
    data: [
      person("anna", ids.acme),
      person("carl", ids.acme, { portalProfile: "CONTACT_COLLABORATOR" }),
      person("sue", ids.acme, { portalStatus: "SUSPENDED" }),
      { ...person("nils", ids.acme), activatedAt: ago(10) },
      person("nell", ids.acme, { portalStatus: "NO_ACCESS" }),
      person("bo", ids.beta, { locale: "sv" }),
      person("gus", ids.gone),
      person("quinn", ids.quiet),
    ],
  });
}, 180_000);

afterAll(async () => {
  if (restoreTransport) setTransport(restoreTransport);
  // A failed beforeAll leaves `f` unset, and Prisma drops an undefined filter.
  if (!f?.tenantId) return;
  const db = f.platform;
  await nothingHappened();
  await db.emailSuppression.deleteMany({ where: { email: { in: PEOPLE.map(emailOf) } } });
  await db.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await db.notificationPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workflowState.deleteMany({ where: { tenantId: f.tenantId } });
  await db.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await db.project.deleteMany({ where: { tenantId: f.tenantId } });
  await db.client.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantCounter.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
}, 120_000);

beforeEach(async () => {
  sent.length = 0;
  const db = f.platform;
  await nothingHappened();
  await db.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await db.notificationPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await db.emailSuppression.deleteMany({ where: { email: { in: PEOPLE.map(emailOf) } } });
  await db.contact.updateMany({ where: { id: { in: [ids.anna, ids.carl, ids.bo] } }, data: { portalStatus: "ACTIVE" } });
  await db.tenant.update({ where: { id: f.tenantId }, data: { status: "ACTIVE" } });
  await setZone(DAY);
}, 60_000);

describe("what a person's mail counts: the portal's own lists, as that person", () => {
  /** One of each, for Acme, an hour ago; and beside each, what must not be counted. */
  async function aDay(): Promise<void> {
    const at = ago(60);
    await agencyComment(await task(), at);
    await approvalAsked(at);
    await task({ for: ids.anna, askedAt: at });
    await task({ kind: "REQUEST", answeredAt: at });
    await task({ kind: "REQUEST", category: "CANCELLED", answeredAt: at });
    await task({ kind: "REQUEST", category: "DONE", completedAt: at, answeredAt: ago(3000) });
    await update(at);
    await file({ uploadedAt: ago(3000), sharedAt: at });

    // The team's own, on the very project the client sees.
    await agencyComment(await task(), at, { visibility: "INTERNAL" });
    await agencyComment(await task({ visibility: "INTERNAL" }), at, { visibility: "INTERNAL" });
    await task({ kind: "REQUEST", visibility: "INTERNAL", answeredAt: at });
    await update(at, { visibility: "INTERNAL" });
    await file({ uploadedAt: at, visibility: "INTERNAL" });
    // Shared, on a project whose portal is off.
    await update(at, { projectId: ids.pOff });
    await approvalAsked(at, { projectId: ids.pOff });
    await file({ uploadedAt: at, sharedAt: at, projectId: ids.pOff });
    // Shared, and told of long ago. A task of the agency's own that is finished is no answer to anybody.
    await update(ago(5000));
    await file({ uploadedAt: ago(5000), sharedAt: ago(5000) });
    await task({ category: "DONE", completedAt: at });
    // Another client's.
    await update(at, { clientId: ids.beta, projectId: ids.pBeta });
  }

  it("is one of each for the main contact, and none of what their portal does not show them", async () => {
    await aDay();
    expect(await countClientNews(await principalOf("anna"), ago(120), NOW)).toEqual({
      replies: 1,
      approvals: 1,
      tasks: 1,
      // The yes and the no both.
      answered: 2,
      finished: 1,
      updates: 1,
      files: 1,
    });
  });

  it("tells a helper of no approval, and nobody of a task given to somebody else", async () => {
    await aDay();
    expect(await countClientNews(await principalOf("carl"), ago(120), NOW)).toMatchObject({ approvals: 0, tasks: 0, replies: 1, updates: 1 });
  });

  it("tells another client's person of their own client's news only", async () => {
    await aDay();
    expect(await countClientNews(await principalOf("bo", ids.beta), ago(120), NOW)).toEqual({ ...NONE, updates: 1 });
  });

  it("counts from the first moment and up to the second, so that two mails in a row tell of a thing once", async () => {
    await aDay();
    const anna = await principalOf("anna");
    expect(await countClientNews(anna, ago(60), ago(59))).toMatchObject({ replies: 1, approvals: 1, tasks: 1, answered: 2, finished: 1, updates: 1, files: 1 });
    expect(await countClientNews(anna, ago(120), ago(60))).toEqual(NONE);
  });

  it("does not tell of what they have done already, nor of what was taken back", async () => {
    const at = ago(60);
    const asked = await task({ for: ids.anna, askedAt: at });
    const approval = await approvalAsked(at);
    const anna = await principalOf("anna");
    expect(await countClientNews(anna, ago(120), NOW)).toEqual({ ...NONE, tasks: 1, approvals: 1 });
    await planted((tx) => tx.workItem.update({ where: { id: asked }, data: { contactCompletedAt: ago(5) }, select: { id: true } }));
    await f.platform.projectVersion.update({
      where: { id: approval },
      data: { approvalStatus: "NOT_REQUESTED", approvalRequestedAt: null },
      select: { id: true },
    });
    expect(await countClientNews(anna, ago(120), NOW)).toEqual(NONE);
  });

  it("tells of what was written long ago and shown to them now; and of a file they are asked about once, as a question", async () => {
    await agencyComment(await task(), ago(5000), { sharedAt: ago(60) });
    await update(ago(5000), { sharedAt: ago(60) });
    const asked = await file({ uploadedAt: ago(70), sharedAt: ago(70) });
    await f.platform.document.update({
      where: { id: asked },
      data: { kind: "DELIVERABLE", approvalStatus: "PENDING", approvalRequestedAt: ago(60), approvalVersionNumber: 1 },
      select: { id: true },
    });
    expect(await countClientNews(await principalOf("anna"), ago(120), NOW)).toEqual({ ...NONE, replies: 1, updates: 1, approvals: 1 });
    // A helper is asked nothing: to them the file is a file.
    expect(await countClientNews(await principalOf("carl"), ago(120), NOW)).toEqual({ ...NONE, replies: 1, updates: 1, files: 1 });
  });

  it("does not take their own words, back in sight with a task shared again, for an answer to the agency's", async () => {
    const id = await task();
    await agencyComment(id, ago(6000), { sharedAt: ago(60) });
    const { id: theirs } = await f.platform.comment.create({
      data: {
        ...placed({}),
        subjectType: "WORK_ITEM",
        subjectId: id,
        authorContactId: ids.anna,
        body: { type: "doc", content: [] },
        bodyText: "thanks",
        createdAt: ago(5000),
      },
      select: { id: true },
    });
    await planted((tx) => tx.comment.update({ where: { id: theirs }, data: { sharedAt: ago(30) }, select: { id: true } }));
    expect(await countClientNews(await principalOf("anna"), ago(120), NOW)).toEqual({ ...NONE, replies: 1 });
  });

  it("is no answer at all, never zeros, when the whole portal is closed to them", async () => {
    await aDay();
    await switchOff("module.portal.enabled");
    expect(await countClientNews(await principalOf("anna"), ago(120), NOW)).toBeNull();
  });
});

describe("who is owed one, and when", () => {
  it("one for everybody at the client whom the portal admits; nobody paused, never invited, newly in, archived or with nothing of theirs", async () => {
    await update(ago(60));
    await update(ago(60), { clientId: ids.gone, projectId: ids.pGone });
    // Quinn's client has news for the team alone, and news on a project whose portal is off.
    const [mine, shut] = [{ clientId: ids.quiet, projectId: ids.pQuiet }, { clientId: ids.quiet, projectId: ids.pShut }];
    await update(ago(60), { ...mine, visibility: "INTERNAL" });
    await agencyComment(await task(mine), ago(60), { ...mine, visibility: "INTERNAL" });
    await file({ ...mine, uploadedAt: ago(60), visibility: "INTERNAL" });
    await update(ago(60), shut);
    await agencyComment(await task(shut), ago(60), shut);
    await task({ ...shut, for: ids.quinn, askedAt: ago(60) });
    await file({ ...shut, uploadedAt: ago(60), sharedAt: ago(60) });
    await approvalAsked(ago(60), shut);
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    expect(await whose()).toEqual(["anna", "carl"]);

    const [mail] = (await mails()).filter((m) => m.receiverId === ids.anna);
    const until = ago(1);
    expect(mail).toMatchObject({
      idempotencyKey: clientNewsKey(ids.anna, until),
      receiverType: "CONTACT",
      toEmail: emailOf("anna"),
      kind: CLIENT_NEWS_MAIL,
      status: "QUEUED",
      // Times only: no number, no name.
      params: { since: ago(24 * 60).toISOString(), until: until.toISOString() },
      sendAfter: until,
      createdAt: until,
      notificationIds: [],
    });
  });

  it("each in their own language, and in the workspace's when they have said none", async () => {
    await update(ago(60));
    await update(ago(60), { clientId: ids.beta, projectId: ids.pBeta });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(3);
    const byPerson = new Map((await mails()).map((m) => [m.receiverId, m.locale]));
    expect(byPerson.get(ids.bo)).toBe("sv");
    expect(byPerson.get(ids.anna)).toBe("en");
  });

  it("an approval is the main contact's to hear of, and a task whoever's it was given to", async () => {
    await approvalAsked(ago(60));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(1);
    expect(await whose()).toEqual(["anna"]);
    await nothingHappened();
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    await task({ for: ids.carl, askedAt: ago(60) });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(1);
    expect(await whose()).toEqual(["carl"]);
  });

  it("waits until the agency has been still for half an hour, but no longer than two hours", async () => {
    await update(ago(70));
    await update(ago(20));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    expect(await enqueueClientNews(f.tenantId, later(9))).toBe(0);
    expect(await enqueueClientNews(f.tenantId, later(10))).toBe(2);
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    await update(ago(125));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
  });

  it("tells of each thing once, and of the next one in the next mail", async () => {
    await update(ago(60));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    // While one is on its way to somebody no other is made for them, whatever
    // happens meanwhile. Nils came in ten minutes ago and has none on its way.
    await update(ago(0));
    expect(await enqueueClientNews(f.tenantId, later(45))).toBe(1);
    expect(await whose()).toEqual(["anna", "carl", "nils"]);
    await allSent();
    expect(await enqueueClientNews(f.tenantId, later(5))).toBe(0);
    expect(await enqueueClientNews(f.tenantId, later(45))).toBe(2);
    const second = (await mails()).filter((m) => m.receiverId === ids.anna).at(-1)!;
    expect(second.params).toEqual({ since: ago(1).toISOString(), until: later(44).toISOString() });
    expect(await countClientNews(await principalOf("anna"), ago(1), later(44))).toEqual({ ...NONE, updates: 1 });
  });

  it("one for what was written long ago and is shown to them now: a comment as much as an update", async () => {
    const shown = [
      async () => agencyComment(await task(), ago(5000), { sharedAt: ago(60) }),
      () => update(ago(5000), { sharedAt: ago(60) }),
    ];
    for (const show of shown) {
      await show();
      expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
      await nothingHappened();
      await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    }
  });

  it("none for what their own people sent, shown to them again or not; one for our version of it, also when that was made out of their sight (slice 153)", async () => {
    const forget = async () => {
      await nothingHappened();
      await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    };
    const counted = async () => (await countClientNews(await principalOf("carl"), ago(120), NOW))!.files;
    await file({ uploadedAt: ago(60), sharedAt: ago(60), from: "anna" });
    await file({ uploadedAt: ago(5000), sharedAt: ago(60), from: "anna" });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    expect(await counted()).toBe(0);
    await forget();
    await ourVersion(await file({ uploadedAt: ago(5000), sharedAt: ago(5000), from: "anna" }), ago(60));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    expect(await counted()).toBe(1);
    await forget();
    await ourVersion(await file({ uploadedAt: ago(5000), sharedAt: ago(60), from: "anna" }), ago(3000));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    expect(await counted()).toBe(1);
  });

  it("tells of the days between, when the last one was closed only now, days after it was made: sent, dropped or given up", async () => {
    const days = (n: number): Date => ago(n * 24 * 60);
    await update(days(4));
    await update(days(2));
    const made = days(3);
    const theLast = (who: Person, status: "SENT" | "SKIPPED" | "DEAD", closedAt: Date) =>
      f.platform.emailOutbox.create({
        data: {
          tenantId: f.tenantId,
          idempotencyKey: clientNewsKey(ids[who], made),
          receiverType: "CONTACT",
          receiverId: ids[who],
          toEmail: emailOf(who),
          kind: CLIENT_NEWS_MAIL,
          locale: "en",
          status,
          createdAt: made,
          updatedAt: closedAt,
          sentAt: status === "SENT" ? closedAt : null,
        },
        select: { id: true },
      });
    for (const status of ["SENT", "SKIPPED", "DEAD"] as const) {
      await theLast("anna", status, ago(50));
      // Carl's went when it was made: what came two days ago has been told of, or was never owed.
      await theLast("carl", "SENT", made);
      expect(await enqueueClientNews(f.tenantId, NOW), status).toBe(1);
      const second = (await mails()).at(-1)!;
      expect(second.receiverId, status).toBe(ids.anna);
      expect(second.params).toEqual({ since: made.toISOString(), until: ago(1).toISOString() });
      await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    }
    expect(await countClientNews(await principalOf("anna"), made, ago(1))).toEqual({ ...NONE, updates: 1 });
  });

  it("on a Monday not while the week's summary may still be made for them: that one would tell them the same", async () => {
    await update(onMonday("07:20"));
    // Carl has stopped the summary, and has nothing to wait for.
    await setClientMail(clientMailToken("summary", f.tenantId, ids.carl), "summary", false, "page");
    expect(await enqueueClientNews(f.tenantId, onMonday("08:30"))).toBe(1);
    expect(await whose()).toEqual(["carl"]);
    expect(await enqueueClientNews(f.tenantId, onMonday("10:59"))).toBe(0);
    expect(await enqueueClientNews(f.tenantId, onMonday("11:00"))).toBe(1);
    expect(await whose()).toEqual(["anna", "carl"]);
  });

  it("once it has been made, what comes after it is told the same morning", async () => {
    await update(onMonday("07:20"));
    await summary("anna", onMonday("08:06"), "SENT");
    // Carl's was dropped, and has told them nothing: another may not be made this week, but it is not eleven yet.
    await summary("carl", onMonday("08:06"), "SKIPPED", "digest:late");
    expect(await enqueueClientNews(f.tenantId, onMonday("08:50"))).toBe(0);
    await update(onMonday("08:20"));
    expect(await enqueueClientNews(f.tenantId, onMonday("08:51"))).toBe(1);
    const [hers] = await mails();
    expect(hers).toMatchObject({ receiverId: ids.anna, params: { since: onMonday("08:06").toISOString(), until: onMonday("08:50").toISOString() } });
    expect(await countClientNews(await principalOf("anna"), onMonday("08:06"), onMonday("08:50"))).toEqual({ ...NONE, updates: 1 });
  });

  it("counts on from Monday's summary, which has told them already; one that was never sent has not", async () => {
    await update(ago(60));
    await summary("anna", ago(40), "SENT");
    await summary("carl", ago(40), "SKIPPED", "digest:late");
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(1);
    expect(await whose()).toEqual(["carl"]);
  });

  it("waits while Monday's summary is on its way to them: that one may still be dropped, and then this one tells them", async () => {
    // One before the summary was made, which it would tell of, and one after.
    await update(ago(60));
    await update(ago(35));
    for (const status of ["QUEUED", "SENDING", "FAILED"] as const) {
      await summary("anna", ago(40), status);
      expect(await enqueueClientNews(f.tenantId, NOW), status).toBe(1);
      expect(await whose(), status).toEqual(["carl"]);
      await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    }
    await summary("anna", ago(40), "SKIPPED", "digest:late");
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    const hers = (await mails()).find((m) => m.receiverId === ids.anna)!;
    expect(hers.params).toMatchObject({ since: ago(24 * 60).toISOString() });
  });

  it("writes to nobody at night, and nothing is lost by it", async () => {
    await update(ago(60));
    await setZone(NIGHT);
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    await setZone(DAY);
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
  });

  it("not a person who said no to this mail, nor an address that takes none; a no to Monday's changes nothing here", async () => {
    await update(ago(60));
    await setClientMail(clientMailToken("news", f.tenantId, ids.anna), "news", false, "page");
    await setClientMail(clientMailToken("summary", f.tenantId, ids.carl), "summary", false, "page");
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(1);
    expect(await whose()).toEqual(["carl"]);
    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    await f.platform.emailSuppression.create({ data: { email: emailOf("carl"), reason: "HARD_BOUNCE", source: "manual" } });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
  });

  it("nobody at all, while the workspace has the mail or the portal switched off, or sends nothing", async () => {
    await update(ago(60));
    await switchOff(MAIL_PREF_KEYS.clientNews);
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key: MAIL_PREF_KEYS.clientNews } });
    await switchOff("module.portal.enabled");
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key: "module.portal.enabled" } });
    await f.platform.tenant.update({ where: { id: f.tenantId }, data: { status: "SUSPENDED" } });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(0);
    await f.platform.tenant.update({ where: { id: f.tenantId }, data: { status: "ACTIVE" } });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
  });

  it("two runs at once make one each: the second waits for the first, and finds its mail on its way", async () => {
    await update(ago(60));
    // A second apart, as two servers' clocks may be: the key alone would let both write.
    const first = new Date(NOW.getTime() - 1000);
    const made = await whileHeld(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`client_news:${f.tenantId}`}))`;
        await tx.emailOutbox.create({
          data: {
            tenantId: f.tenantId,
            idempotencyKey: clientNewsKey(ids.anna, first),
            receiverType: "CONTACT",
            receiverId: ids.anna,
            toEmail: emailOf("anna"),
            kind: CLIENT_NEWS_MAIL,
            locale: "en",
            params: { since: ago(120).toISOString(), until: first.toISOString() },
            createdAt: first,
          },
          select: { id: true },
        });
      },
      () => enqueueClientNews(f.tenantId, NOW),
    );
    expect(made).toBe(1);
    expect(await whose()).toEqual(["anna", "carl"]);
  });
});

describe("the mail that is sent", () => {
  const drain = () => drainOutbox(50, { tenantId: f.tenantId });
  const statusOf = async (who: Person) => {
    const row = (await mails()).find((m) => m.receiverId === ids[who]);
    return row && [row.status, row.lastError];
  };

  it("is from the agency, says what there is and how much of it waits, and names no task, project, file or client", async () => {
    const taskId = await task();
    await agencyComment(taskId, ago(70));
    await approvalAsked(ago(60));
    await file({ uploadedAt: ago(80), sharedAt: ago(80) });
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    expect((await drain()).sent).toBe(2);

    const mail = sent.find((m) => m.to === emailOf("anna"))!;
    const token = clientMailToken("news", f.tenantId, ids.anna);
    expect(mail.from).toContain(agency);
    expect(mail.subject).toBe(`${agency}: 2 things are waiting for you`);
    expect(mail.text).toContain(
      `${agency} has written to you about a task, asks you to approve something and has put a file in your portal.`,
    );
    expect(mail.text.startsWith("Hi anna,\n")).toBe(true);
    expect(mail.text).toContain(`/portal/unsubscribe/${token}`);
    expect(mail.listUnsubscribe).toMatch(new RegExp(`/api/client-summary/unsubscribe/${token}$`));
    for (const name of [NAMES.acme, NAMES.beta, NAMES.project, NAMES.task, NAMES.file]) expect(mail.subject + mail.text + mail.html!).not.toContain(name);
    const helper = sent.find((m) => m.to === emailOf("carl"))!;
    expect(helper.subject).toBe(`${agency}: 1 thing is waiting for you`);
    expect(helper.text).not.toContain("approve");
    expect(await statusOf("anna")).toEqual(["SENT", null]);
  });

  it("is written in Swedish to whoever reads it", async () => {
    await update(ago(60), { clientId: ids.beta, projectId: ids.pBeta });
    await enqueueClientNews(f.tenantId, NOW);
    expect((await drain()).sent).toBe(1);
    expect(sent[0]!.subject).toBe(`${agency}: en nyhet till dig`);
    expect(sent[0]!.text).toContain(`${agency} har skrivit en uppdatering.`);
  });

  it("is not sent when nothing is left to say: the reply was taken back meanwhile", async () => {
    const comment = await agencyComment(await task(), ago(60));
    expect(await enqueueClientNews(f.tenantId, NOW)).toBe(2);
    await f.platform.comment.update({ where: { id: comment }, data: { deletedAt: ago(1) }, select: { id: true } });
    expect(await drain()).toMatchObject({ sent: 0, skipped: 2 });
    expect(sent).toHaveLength(0);
    // Not dropped, only empty: no reason is kept, and the next one counts from here.
    expect(await statusOf("anna")).toEqual(["SKIPPED", null]);
  });

  it("is dropped when they said no, were paused, or their workspace switched it off after it was made", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    await setClientMail(clientMailToken("news", f.tenantId, ids.anna), "news", false, "one_click");
    await f.platform.contact.update({ where: { id: ids.carl }, data: { portalStatus: "SUSPENDED" }, select: { id: true } });
    expect(await drain()).toMatchObject({ sent: 0, skipped: 2 });
    expect(await statusOf("anna")).toEqual(["SKIPPED", "digest:unwanted"]);
    expect(await statusOf("carl")).toEqual(["SKIPPED", "digest:unwanted"]);

    await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
    await f.platform.notificationPreference.deleteMany({ where: { tenantId: f.tenantId } });
    await enqueueClientNews(f.tenantId, NOW);
    await switchOff(MAIL_PREF_KEYS.clientNews);
    expect(await drain()).toMatchObject({ sent: 0, skipped: 1 });
    expect(sent).toHaveLength(0);
  });

  it("dropped because they were not to get it, it has told nobody: the next one starts where it did", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    const paused = (portalStatus: "SUSPENDED" | "ACTIVE") =>
      f.platform.contact.update({ where: { id: ids.anna }, data: { portalStatus }, select: { id: true } });
    await paused("SUSPENDED");
    expect(await drain()).toMatchObject({ sent: 1, skipped: 1 });
    expect(await enqueueClientNews(f.tenantId, later(5))).toBe(0);
    await paused("ACTIVE");
    // Hers alone: Carl's went, and there is nothing new.
    expect(await enqueueClientNews(f.tenantId, later(10))).toBe(1);
    const next = (await mails()).at(-1)!;
    expect(next).toMatchObject({ receiverId: ids.anna, status: "QUEUED", params: { since: ago(24 * 60).toISOString(), until: later(9).toISOString() } });
    expect(await countClientNews(await principalOf("anna"), ago(24 * 60), later(9))).toEqual({ ...NONE, updates: 1 });
  });

  it("on a Monday goes at once to whoever has had the summary, and waits for eleven with whoever may still get it", async () => {
    await summary("anna", onMonday("08:06"), "SENT");
    await update(onMonday("08:20"));
    // Carl gets no summary as it is made, and does again as it is to go.
    await setClientMail(clientMailToken("summary", f.tenantId, ids.carl), "summary", false, "page");
    expect(await enqueueClientNews(f.tenantId, onMonday("08:51"))).toBe(2);
    await f.platform.notificationPreference.deleteMany({ where: { tenantId: f.tenantId } });
    // The queue goes by the real clock: it is moved to that Monday, and stands there.
    vi.useFakeTimers({ toFake: ["Date"], now: onMonday("08:52") });
    try {
      expect(await drain()).toMatchObject({ sent: 1, held: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(await statusOf("anna")).toEqual(["SENT", null]);
    expect((await mails()).find((m) => m.receiverId === ids.carl)).toMatchObject({ status: "QUEUED", sendAfter: onMonday("11:00") });
  });

  it("goes however late the mail service comes back: what still stands is still worth saying", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    const longAgo = ago(9 * 60);
    await f.platform.emailOutbox.updateMany({ where: { tenantId: f.tenantId }, data: { createdAt: longAgo, sendAfter: longAgo } });
    expect((await drain()).sent).toBe(2);
  });

  it("waits for the morning when the day was over before it could go", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    await setZone(NIGHT);
    expect(await drain()).toMatchObject({ sent: 0, skipped: 0, held: 2 });
    const held = (await mails()).find((m) => m.receiverId === ids.anna)!;
    expect(held).toMatchObject({ status: "QUEUED", quietHeld: true, attempts: 0, lockedAt: null });
    expect(held.sendAfter.getTime()).toBeGreaterThan(NOW.getTime());
    expect(isNewsHour(held.sendAfter, NIGHT, true)).toBe(true);
    expect(isNewsHour(new Date(held.sendAfter.getTime() - MINUTE), NIGHT, true)).toBe(false);
    // Nothing goes before that; then it says what still stands.
    expect((await drain()).sent).toBe(0);
    await setZone(DAY);
    await f.platform.emailOutbox.updateMany({ where: { tenantId: f.tenantId }, data: { sendAfter: ago(1) } });
    expect((await drain()).sent).toBe(2);
  });

  it("is not sent when it has waited, and Monday's summary has told them all of it meanwhile", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    await f.platform.emailOutbox.updateMany({
      where: { tenantId: f.tenantId },
      data: { status: "FAILED", attempts: 1, createdAt: ago(300), sendAfter: ago(1) },
    });
    await summary("anna", ago(200), "SENT");
    // Carl's was never sent, and has told them nothing.
    await summary("carl", ago(200), "SKIPPED", "digest:late");
    expect(await drain()).toMatchObject({ sent: 1, skipped: 1 });
    expect(await statusOf("anna")).toEqual(["SKIPPED", CLIENT_NEWS_TOLD]);
    expect(await statusOf("carl")).toEqual(["SENT", null]);
  });

  it("waits for a summary that has not gone yet, and tells them itself when that one is dropped", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    const waited = { status: "FAILED", attempts: 1, createdAt: ago(300), sendAfter: ago(1) } as const;
    await f.platform.emailOutbox.updateMany({ where: { tenantId: f.tenantId }, data: waited });
    const { id: late } = await summary("anna", ago(200), "FAILED");
    expect(await drain()).toMatchObject({ sent: 1, skipped: 0, held: 1 });
    expect(await statusOf("carl")).toEqual(["SENT", null]);
    const held = (await mails()).find((m) => m.receiverId === ids.anna)!;
    // No try is counted for it, and it is asked about again in a few minutes.
    expect(held).toMatchObject({ status: "QUEUED", quietHeld: true, attempts: 1, lockedAt: null });
    expect(held.sendAfter.getTime()).toBeGreaterThan(Date.now());
    expect(held.sendAfter.getTime()).toBeLessThanOrEqual(Date.now() + 10 * MINUTE);

    await f.platform.emailOutbox.update({ where: { id: late }, data: { status: "SKIPPED", lastError: "digest:late" }, select: { id: true } });
    await f.platform.emailOutbox.update({ where: { id: held.id }, data: { sendAfter: ago(1) }, select: { id: true } });
    expect(await drain()).toMatchObject({ sent: 1, held: 0 });
    expect(await statusOf("anna")).toEqual(["SENT", null]);
  });

  it("goes even when the counting takes most of the time there is: each pass sends what it has counted, and hands back the rest", async () => {
    await update(ago(60));
    await enqueueClientNews(f.tenantId, NOW);
    const clock = vi.spyOn(Date, "now");
    const real = (): number => Math.floor(performance.timeOrigin + performance.now());
    const count = vi.mocked(countClientNews);
    const counted = count.getMockImplementation()!;
    count.mockImplementationOnce(async (...asked) => {
      const counts = await counted(...asked);
      clock.mockImplementation(() => real() + 9_000);
      return counts;
    });
    try {
      expect(await drainOutbox(50, { tenantId: f.tenantId, sendUntil: real() + 16_000 })).toMatchObject({ sent: 1, failed: 0, released: 1 });
    } finally {
      clock.mockRestore();
    }
    // Not counted as a try, and at the head of the next pass.
    expect((await mails()).map((m) => [m.status, m.attempts]).sort()).toEqual([["QUEUED", 0], ["SENT", 1]]);
    expect((await drain()).sent).toBe(1);
  });
});

describe("the no a person says to it", () => {
  it("stops this mail and not Monday's, once, and only they themselves can start it again", async () => {
    const token = clientMailToken("news", f.tenantId, ids.anna);
    const recorded = async (what: string) => (await f.audits(what)).filter((a) => a.targetId === ids.anna).length;
    const [stops, starts] = [await recorded("contact.news_stopped"), await recorded("contact.news_started")];
    expect(await Promise.all([setClientMail(token, "news", false, "one_click"), setClientMail(token, "news", false, "page")])).toEqual(["done", "done"]);
    expect(await recorded("contact.news_stopped")).toBe(stops + 1);
    expect(await readClientMailChoice(token)).toEqual({ wants: { news: false, summary: true }, sent: { news: true, summary: true } });

    expect(await setClientMail(token, "news", true, "page")).toBe("signIn");
    expect(await setClientMail(token, "news", true, "page", ids.carl)).toBe("signIn");
    expect(await setClientMail(token, "news", true, "page", ids.anna)).toBe("done");
    expect(await recorded("contact.news_started")).toBe(starts + 1);
    expect((await readClientMailChoice(token))?.wants).toEqual({ news: true, summary: true });
  });

  it("the page says which of the two the workspace sends at all", async () => {
    await switchOff(MAIL_PREF_KEYS.clientNews);
    const token = clientMailToken("summary", f.tenantId, ids.anna);
    expect(await readClientMailChoice(token)).toEqual({ wants: { news: true, summary: true }, sent: { news: false, summary: true } });
  });
});

describe("the moments the database keeps for it, through the services that make them", () => {
  const owner = () => ({ tenantId: f.tenantId, actor: actorFor(f.seats.owner.memberId) });
  const stamps = (id: string) =>
    f.platform.workItem.findUniqueOrThrow({ where: { id }, select: { contactAskedAt: true, requestAnsweredAt: true } });
  const sharedAt = async (id: string) =>
    (await f.platform.document.findUniqueOrThrow({ where: { id }, select: { sharedAt: true } })).sharedAt;
  const shownAt = async (comment: string, post: string) => [
    (await f.platform.comment.findUniqueOrThrow({ where: { id: comment }, select: { sharedAt: true } })).sharedAt,
    (await f.platform.projectUpdate.findUniqueOrThrow({ where: { id: post }, select: { sharedAt: true } })).sharedAt,
  ];
  const moved = (itemId: string, to: "TODO" | "DONE") => moveItem(owner(), { itemId, stateId: states[`${ids.pOn}:${to}`]! });
  /** The database's own clock, which writes them. */
  const dbNow = async (): Promise<Date> => (await f.platform.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`)[0]!.at;
  const soon = (at: Date | null, since: Date) => at !== null && at.getTime() >= since.getTime() - 1 && at.getTime() - since.getTime() < 60_000;

  it("when a task was given to somebody at the client; taken back it is forgotten, and given again it is new", async () => {
    const id = await task();
    let since = await dbNow();
    await assignItemToContact(owner(), id, ids.anna);
    const first = (await stamps(id)).contactAskedAt;
    expect(soon(first, since)).toBe(true);
    // Whatever else changes about the task leaves it as it stands.
    await f.platform.workItem.update({ where: { id }, data: { title: `Renamed ${run}` }, select: { id: true } });
    expect((await stamps(id)).contactAskedAt).toEqual(first);
    await assignItem(owner(), id, f.seats.owner.memberId);
    expect((await stamps(id)).contactAskedAt).toBeNull();
    since = await dbNow();
    await assignItemToContact(owner(), id, ids.carl);
    expect(soon((await stamps(id)).contactAskedAt, since)).toBe(true);
  });

  it("when a task of theirs that was over was opened again: it waits for them once more", async () => {
    const id = await task({ for: ids.anna, askedAt: ago(5000) });
    await moved(id, "DONE");
    expect((await stamps(id)).contactAskedAt).toEqual(ago(5000));
    const since = await dbNow();
    await moved(id, "TODO");
    expect(soon((await stamps(id)).contactAskedAt, since)).toBe(true);
    const at = new Date((await dbNow()).getTime() + 31 * MINUTE);
    expect(await countClientNews(await principalOf("anna"), ago(5), at)).toEqual({ ...NONE, tasks: 1 });
    expect(await enqueueClientNews(f.tenantId, at)).toBe(1);
  });

  it("when the agency said yes or no to the client's request, and not when somebody at the client wrote it", async () => {
    const anna = await principalOf("anna");
    const ask = async (title: string) => (await createPortalRequest(anna, { projectId: ids.pOn, title, body: null })).id;
    const [yes, no] = [await ask(`Yes ${run}`), await ask(`No ${run}`)];
    expect(await stamps(yes)).toEqual({ contactAskedAt: null, requestAnsweredAt: null });
    const since = await dbNow();
    await triageItem(owner(), yes, { verb: "ACCEPT" });
    await triageItem(owner(), no, { verb: "DECLINE", reason: `Not this year ${run}` });
    for (const id of [yes, no]) expect(soon((await stamps(id)).requestAnsweredAt, since)).toBe(true);
    // Both are told of, to everybody at the client, once the agency is still.
    const at = new Date((await dbNow()).getTime() + 31 * MINUTE);
    expect(await enqueueClientNews(f.tenantId, at)).toBe(3);
    expect(await countClientNews(anna, ago(5), at)).toEqual({ ...NONE, answered: 2 });
    // The no taken back is an answer too: they may have been mailed about the no.
    const back = await dbNow();
    await moved(no, "TODO");
    expect((await stamps(no)).requestAnsweredAt!.getTime()).toBeGreaterThanOrEqual(back.getTime());
  });

  it("when a comment or an update the team had kept to itself was shown to the client; hidden it is forgotten", async () => {
    const comment = await agencyComment(await task(), ago(5000), { visibility: "INTERNAL" });
    const post = await update(ago(5000), { visibility: "INTERNAL" });
    expect(await shownAt(comment, post)).toEqual([null, null]);
    const since = await dbNow();
    await setCommentVisibility(owner(), comment, "CLIENT_VISIBLE", { editedAt: null });
    await setUpdateVisibility(owner(), post, "CLIENT_VISIBLE");
    for (const at of await shownAt(comment, post)) expect(soon(at, since)).toBe(true);
    const at = new Date((await dbNow()).getTime() + 31 * MINUTE);
    expect(await countClientNews(await principalOf("anna"), ago(5), at)).toEqual({ ...NONE, replies: 1, updates: 1 });
    await setCommentVisibility(owner(), comment, "INTERNAL", { editedAt: null });
    await setUpdateVisibility(owner(), post, "INTERNAL");
    expect(await shownAt(comment, post)).toEqual([null, null]);
  });

  it("when a file was shown to the client, which is not when it was uploaded; hidden it is forgotten", async () => {
    const id = await file({ uploadedAt: ago(3000), visibility: "INTERNAL" });
    expect(await sharedAt(id)).toBeNull();
    const since = await dbNow();
    await changeVisibility(owner(), id, "CLIENT_VISIBLE", 1);
    const at = await sharedAt(id);
    expect(soon(at, since)).toBe(true);
    await f.platform.document.update({ where: { id }, data: { name: `Renamed ${run}` }, select: { id: true } });
    expect(await sharedAt(id)).toEqual(at);
    const now = new Date((await dbNow()).getTime() + 31 * MINUTE);
    expect(await countClientNews(await principalOf("anna"), ago(5), now)).toEqual({ ...NONE, files: 1 });
    expect(await enqueueClientNews(f.tenantId, now)).toBe(3);
    await changeVisibility(owner(), id, "INTERNAL");
    expect(await sharedAt(id)).toBeNull();
  });

  it("cannot be written by hand: the database puts back what it knows", async () => {
    const id = await task({ for: ids.anna, askedAt: ago(100) });
    await f.platform.workItem.update({
      where: { id },
      data: { contactAskedAt: ago(1), requestAnsweredAt: ago(1) },
      select: { id: true },
    });
    expect(await stamps(id)).toEqual({ contactAskedAt: ago(100), requestAnsweredAt: null });
    const doc = await file({ uploadedAt: ago(100), sharedAt: ago(90) });
    await f.platform.document.update({ where: { id: doc }, data: { sharedAt: ago(1) }, select: { id: true } });
    expect(await sharedAt(doc)).toEqual(ago(90));
    // What they could read from the start has a day of its own, and none here.
    const [comment, post] = [await agencyComment(id, ago(100)), await update(ago(100))];
    await f.platform.comment.update({ where: { id: comment }, data: { sharedAt: ago(1) }, select: { id: true } });
    await expect(
      f.platform.projectUpdate.update({ where: { id: post }, data: { sharedAt: ago(1) }, select: { id: true } }),
    ).rejects.toThrow(/UPDATE_IMMUTABLE/);
    expect(await shownAt(comment, post)).toEqual([null, null]);
  });
});

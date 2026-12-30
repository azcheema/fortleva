import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant } from "@/db";
import { DomainError } from "@/lib/domain-error";
import { actorFor, setupTenant, whileHeld } from "@/members/dbtest-fixture";

import {
  acknowledgeNotice,
  closeRateCard,
  createEntry,
  createRateCard,
  deleteEntry,
  getNoticeStatus,
  listBillRateCards,
  listCostRateCards,
  repriceRateCard,
  resetTimeDefaultsMemo,
  updateEntry,
  type RateScope,
} from "./index";

/**
 * What a rate does to the hours that are ALREADY LOGGED (slice 158): nothing, unless
 * somebody says so, and then exactly the ones it applies to. The tiers, the one open
 * card and the encrypted cost are `time.dbtest.ts`'s.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
const client = randomUUID();
const other = randomUUID();
const care = randomUUID();

const ctx = () => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    if (e instanceof AuthzError) return e.reason;
    throw e;
  }
};

let keys = 0;
/** One of its own for every rule: nothing a rate does here reaches the next test. */
const project = async (clientId = client): Promise<string> => {
  const id = randomUUID();
  await f.platform.project.create({
    data: {
      id, tenantId: f.tenantId, clientId, key: `RT${++keys}`, name: `Rates ${keys}`, billingCurrency: "SEK",
      hoursSharingMode: "BILLABLE_AMOUNT",
    },
  });
  return id;
};
const hour = async (projectId: string | null, day: string, more: { billable?: boolean; serviceId?: string } = {}): Promise<string> =>
  (await createEntry(ctx(), { projectId, description: "Work", durationText: "1h", localDate: day, ...more })).id;

type Rate = {
  scope?: RateScope; memberId?: string; projectId?: string; serviceId?: string; amount: string; effectiveFrom: string; alsoLogged?: boolean;
};
const rate = ({ scope = "PROJECT", ...more }: Rate) => createRateCard(ctx(), { kind: "BILL", scope, currency: "SEK", ...more });
const cost = ({ scope = "TENANT", ...more }: Rate) => createRateCard(ctx(), { kind: "COST", scope, currency: "SEK", ...more });
const again = (rateCardId: string, fromDate?: string, page?: number) =>
  repriceRateCard(ctx(), fromDate ? { rateCardId, mode: "FROM_DATE", fromDate } : { rateCardId, mode: "ALL_UNBILLED" }, page);

const row = (id: string) =>
  f.platform.timeEntry.findUniqueOrThrow({
    where: { id },
    select: { billRate: true, currency: true, rateSource: true, billRateCardId: true, costRateCardId: true },
  });
const prices = async (...ids: string[]): Promise<(number | null)[]> => {
  const out: (number | null)[] = [];
  for (const id of ids) {
    const { billRate } = await row(id);
    out.push(billRate === null ? null : Number(billRate));
  }
  return out;
};
/** What is written down of a change… */
const COUNTED = { repriced: 0, skippedLocked: 0, onInvoice: 0 };
/** …and what its answer says to somebody who reaches everything. */
const NOTHING = { ...COUNTED, limited: false };
const changed = (repriced: number) => ({ ...NOTHING, repriced });
/** A project's rates, the latest first: what each comes to, its first day and its last. */
const daysOf = async (projectId: string) =>
  (await listBillRateCards(ctx(), { projectId })).map((c) => [Number(c.amount), c.effectiveFrom, c.lastDay]);
/** With one right of the owner's taken away while `then` runs. */
const without = async (code: string, then: () => Promise<void>): Promise<void> => {
  const role = { tenantId: f.tenantId, roleId: f.seats.owner.roleId };
  const { id: permissionId } = await f.platform.permission.findFirstOrThrow({ where: { code } });
  // Permission changes are cached per tenant by permissionsVersion.
  const heard = () => f.platform.tenant.update({ where: { id: f.tenantId }, data: { permissionsVersion: { increment: 1 } } });
  expect((await f.platform.rolePermission.deleteMany({ where: { ...role, permissionId } })).count).toBe(1);
  await heard();
  try {
    await then();
  } finally {
    await f.platform.rolePermission.create({ data: { ...role, permissionId } });
    await heard();
  }
};
/** Straight into the row, as the member whose workspace it is: what the services have no verb for. */
const set = (id: string, data: object) =>
  withTenant(f.tenantId, { type: "member", id: f.seats.owner.memberId }, (tx) =>
    tx.timeEntry.update({ where: { id }, data, select: { id: true } }),
  );

beforeAll(async () => {
  resetTimeDefaultsMemo();
  f = await setupTenant("rates");
  await f.platform.client.create({ data: { id: client, tenantId: f.tenantId, name: "Acme" } });
  await f.platform.client.create({ data: { id: other, tenantId: f.tenantId, name: "Beta" } });
  await f.platform.service.create({
    data: { id: care, tenantId: f.tenantId, clientId: client, name: "Care", kind: "RECURRING", billingInterval: "MONTHLY" },
  });
  await acknowledgeNotice(ctx(), (await getNoticeStatus(ctx())).notice!.id);
}, 60_000);

afterAll(async () => {
  const db = f.platform;
  const all = { where: { tenantId: f.tenantId } };
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.time_maintenance', 'on', true)`;
      await tx.$executeRaw`SELECT set_config('app.time_lock_bypass', 'on', true)`;
      await tx.timeEntry.deleteMany(all);
      await tx.rateCard.deleteMany(all);
      await tx.projectTimeSummary.deleteMany(all);
      await tx.staffNoticeAcknowledgment.deleteMany(all);
      await tx.staffNotice.deleteMany(all);
      await tx.workType.deleteMany(all);
    },
    { timeout: 30_000 },
  );
  await db.service.deleteMany(all);
  await db.memberClient.deleteMany(all);
  await db.memberProject.deleteMany(all);
  await db.project.deleteMany(all);
  await db.client.deleteMany(all);
  await db.tenantCounter.deleteMany(all);
  await db.tenantPreference.deleteMany(all);
  // What an hour costs is encrypted, and that made the workspace a key.
  await db.tenantKey.deleteMany(all);
  resetTimeDefaultsMemo();
  await f.cleanup();
}, 60_000);

describe("a rate, and the hours already logged", () => {
  it("prices the hours logged before there was any rate: in the same go, or later from its menu", async () => {
    const p = await project();
    const hours = [
      await hour(p, "2026-07-10"),
      await hour(p, "2026-07-20"),
      await hour(p, "2026-07-20", { billable: false }),
      await hour(null, "2026-07-20"),
    ] as const;
    expect(await prices(...hours)).toEqual([null, null, null, null]);

    // One that has no price is no hour of it: what is not billed, and what is for no project.
    const present = await rate({ scope: "TENANT", amount: "900", effectiveFrom: "2026-07-15", alsoLogged: true });
    expect([present.logged, present.lastDay, present.tookOver]).toEqual([changed(1), null, false]);
    expect(await prices(...hours)).toEqual([null, 900, null, null]);
    expect(await row(hours[1])).toMatchObject({ currency: "SEK", rateSource: "TENANT", billRateCardId: present.id });
    // …and the client's month is counted again.
    const july = async () => {
      const [month] = await f.platform.projectTimeSummary.findMany({ where: { projectId: p }, select: { billableAmount: true, currency: true } });
      return [Number(month!.billableAmount), month!.currency];
    };
    expect(await july()).toEqual([900, "SEK"]);

    // FOR THE TIME BEFORE IT: it lasts until the one that is there begins, and ends nothing.
    const before = await rate({ scope: "TENANT", amount: "800", effectiveFrom: "2026-07-01" });
    expect([before.logged, before.lastDay, before.tookOver]).toEqual([null, "2026-07-14", false]);
    const cards = async () =>
      (await listBillRateCards(ctx(), { scope: "TENANT" })).map((c) => [c.amount, c.effectiveFrom, c.lastDay]);
    expect(await cards()).toEqual([
      ["900", "2026-07-15", null],
      ["800", "2026-07-01", "2026-07-14"],
    ]);
    expect(await prices(...hours)).toEqual([null, 900, null, null]);
    expect(await again(before.id)).toEqual(changed(1));
    expect(await prices(...hours)).toEqual([800, 900, null, null]);
    expect(await july()).toEqual([1700, "SEK"]);
    // It says what it changed, so a second time it says nothing.
    expect(await again(before.id)).toEqual(NOTHING);
    expect(await prices(await hour(p, "2026-07-14"), await hour(p, "2026-07-15"))).toEqual([800, 900]);

    const said = async (action: string) => (await f.audits(action)).map((a) => a.metadata);
    expect(await said("time_entry.repriced")).toEqual([
      { mode: "ALL_UNBILLED", ...COUNTED, repriced: 1 },
      { mode: "ALL_UNBILLED", ...COUNTED, repriced: 1 },
      { mode: "ALL_UNBILLED", ...COUNTED },
    ]);
    expect(await said("rate_card.closed")).toEqual([]);
    expect((await said("rate_card.created"))[1]).toMatchObject({ effectiveFrom: "2026-07-01", effectiveTo: "2026-07-15" });
  }, 60_000);

  // The high of slice 158's review: the form begins on today, so the time before is priced by a second
  // rate, made with its end; and what has an end could be neither ended nor taken over from.
  it("puts right a wrong amount for days that are over, and takes over from the middle of one that has ended", async () => {
    const p = await project();
    const good = await rate({ projectId: p, amount: "900", effectiveFrom: "2026-07-15" });
    const hours = [await hour(p, "2026-07-02"), await hour(p, "2026-07-10"), await hour(p, "2026-07-20")] as const;
    const wrong = await rate({ projectId: p, amount: "80", effectiveFrom: "2026-07-01", alsoLogged: true });
    expect(wrong.logged).toEqual(changed(2));
    expect(await prices(...hours)).toEqual([80, 80, 900]);

    const right = await rate({ projectId: p, amount: "850", effectiveFrom: "2026-07-01", alsoLogged: true });
    expect([right.tookOver, right.lastDay, right.logged]).toEqual([true, "2026-07-14", changed(2)]);
    // The next one begins where the one before was to end: there is no day it adds.
    expect(right.outlasts).toBeNull();
    expect(await prices(...hours)).toEqual([850, 850, 900]);
    const dearer = await rate({ projectId: p, amount: "870", effectiveFrom: "2026-07-08", alsoLogged: true });
    expect([dearer.tookOver, dearer.lastDay, dearer.logged]).toEqual([true, "2026-07-14", changed(1)]);
    expect(await prices(...hours)).toEqual([850, 870, 900]);

    // Two begin on the 1st: the wrong one, which applies to no day now, and the right one.
    expect((await daysOf(p)).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [80, "2026-07-01", "2026-06-30"],
      [850, "2026-07-01", "2026-07-07"],
      [870, "2026-07-08", "2026-07-14"],
      [900, "2026-07-15", null],
    ]);
    const ended = (await f.audits("rate_card.closed")).map((a) => [a.targetId, a.metadata]);
    expect(ended).toEqual([
      [wrong.id, { effectiveTo: "2026-07-01", was: "2026-07-15", replacedBy: right.id }],
      [right.id, { effectiveTo: "2026-07-08", was: "2026-07-15", replacedBy: dearer.id }],
    ]);
    // One that has no next one goes on, whatever end the one before it had, and says which that was.
    await closeRateCard(ctx(), good.id, "2026-07-31");
    const on = await rate({ projectId: p, amount: "950", effectiveFrom: "2026-07-25" });
    expect(on).toMatchObject({ tookOver: true, lastDay: null, outlasts: "2026-07-31" });
    // Up to the next one, if that begins later than the old one was to end.
    await closeRateCard(ctx(), on.id, "2026-07-31");
    await rate({ projectId: p, amount: "990", effectiveFrom: "2026-09-01" });
    expect(await rate({ projectId: p, amount: "960", effectiveFrom: "2026-07-25" })).toMatchObject({ lastDay: "2026-08-31", outlasts: "2026-07-31" });
    // Where there was none there is nothing to outlast.
    expect(await rate({ projectId: p, amount: "1", effectiveFrom: "2025-01-01" })).toMatchObject({ tookOver: false, outlasts: null });
  });

  it("is no end for an earlier one when it applies to no day", async () => {
    const p = await project();
    // Ended on its first day, the way "End this rate" did it until slice 158.
    const day = new Date("2026-08-10T00:00:00Z");
    await f.platform.rateCard.create({
      data: {
        tenantId: f.tenantId, kind: "BILL", scope: "PROJECT", projectId: p, amount: "1", currency: "SEK",
        effectiveFrom: day, effectiveTo: day, createdByMemberId: f.seats.owner.memberId,
      },
    });
    expect((await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" })).lastDay).toBeNull();
    expect(await prices(await hour(p, "2026-08-20"))).toEqual([1000]);
  });

  it("asks for the right to change logged hours too, and adds nothing without it", async () => {
    const p = await project();
    const logged = await hour(p, "2026-08-10");
    const was = await prices(logged);
    await without("time:reprice", async () => {
      expect(await codeOf(rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01", alsoLogged: true }))).toBe("FORBIDDEN");
      expect(await listBillRateCards(ctx(), { projectId: p })).toEqual([]);
      expect(await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" })).toMatchObject({ logged: null });
    });
    expect(await prices(logged)).toEqual(was);
  });

  it("gives what hours cost to nobody's hands who may not manage it, though they may change logged hours", async () => {
    const p = await project();
    const logged = await hour(p, "2026-08-11");
    const costs = await cost({ amount: "510", effectiveFrom: "2026-08-11" });
    const price = await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-11" });
    const was = (await row(logged)).costRateCardId;
    expect(was).not.toBe(costs.id);
    await without("rate:manage_cost", async () => {
      expect(await codeOf(again(costs.id))).toBe("FORBIDDEN");
      expect(await again(price.id)).toEqual(changed(1));
    });
    expect((await row(logged)).costRateCardId).toBe(was);
    await closeRateCard(ctx(), costs.id, null);
  });

  it("changes one half: what an hour costs you is no price, and a price is no cost", async () => {
    const p = await project();
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" });
    const logged = await hour(p, "2026-08-10");
    // A dearer one since, given to no logged hour yet: to look both halves up would give it away.
    const dearer = await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-08-05" });
    const first = await cost({ amount: "500", effectiveFrom: "2026-08-01", alsoLogged: true });
    expect(first.logged!.repriced).toBeGreaterThan(0);
    expect((await row(logged)).costRateCardId).toBe(first.id);
    expect(await prices(logged)).toEqual([1000]);
    // The other way round.
    await cost({ amount: "550", effectiveFrom: "2026-08-05" });
    expect(await again(dearer.id)).toEqual(changed(1));
    expect(await prices(logged)).toEqual([1100]);
    expect((await row(logged)).costRateCardId).toBe(first.id);
  });

  it("moves no hour between two rates that are not it, and takes itself off the hours it has left", async () => {
    const p = await project();
    const old = await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" });
    const logged = await hour(p, "2026-08-10");
    await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-08-05" });
    // One for everyone, from the same days: the project's own are closer.
    await rate({ scope: "TENANT", amount: "950", effectiveFrom: "2026-08-01", alsoLogged: true });
    expect(await prices(logged)).toEqual([1000]);
    // The old one's own menu: it no longer applies to that day.
    expect(await again(old.id)).toEqual(changed(1));
    expect(await prices(logged)).toEqual([1100]);
  });

  it("gives a member's, a member-in-project and an agreement's rate to the hours each is for, and to no others", async () => {
    const [p, elsewhere] = [await project(), await project()];
    // Somebody who has no other hours here, and an agreement that has none.
    const { memberId } = f.seats.employee;
    const { id: serviceId } = await f.platform.service.create({
      data: { tenantId: f.tenantId, clientId: client, name: "Hosting", kind: "RECURRING", billingInterval: "MONTHLY" },
      select: { id: true },
    });
    const [here, there, forIt, owners] = [
      await hour(p, "2026-04-10"), await hour(elsewhere, "2026-04-10"), await hour(p, "2026-04-10", { serviceId }), await hour(p, "2026-04-10"),
    ] as const;
    for (const id of [here, there, forIt]) await set(id, { memberId });
    const all = () => prices(here, there, forIt, owners);
    expect(await all()).toEqual([null, null, null, null]);
    const member = await rate({ scope: "MEMBER", memberId, amount: "700", effectiveFrom: "2026-04-01", alsoLogged: true });
    expect([member.logged, await all()]).toEqual([changed(3), [700, 700, 700, null]]);
    const inProject = await rate({ scope: "PROJECT_MEMBER", memberId, projectId: p, amount: "750", effectiveFrom: "2026-04-01", alsoLogged: true });
    expect([inProject.logged, await all()]).toEqual([changed(2), [750, 700, 750, null]]);
    const agreement = await rate({ scope: "SERVICE", serviceId, amount: "1300", effectiveFrom: "2026-04-01", alsoLogged: true });
    expect([agreement.logged, await all()]).toEqual([changed(1), [750, 700, 1300, null]]);
    // Two taken back: looked up again, each falls to the closest that is left; and the last, to none.
    for (const { id } of [agreement, inProject]) {
      await closeRateCard(ctx(), id, null);
      expect((await again(id)).repriced).toBeGreaterThan(0);
    }
    expect(await all()).toEqual([700, 700, 700, null]);
    await closeRateCard(ctx(), member.id, null);
    expect(await again(member.id)).toEqual(changed(3));
    expect(await all()).toEqual([null, null, null, null]);
  });

  it("reaches the clients its holder reaches, and what is for no client", async () => {
    const [here, there] = [await project(), await project(other)];
    const hours = [await hour(here, "2025-03-10"), await hour(there, "2025-03-10"), await hour(null, "2025-03-10")] as const;
    // For everyone, so for March 2025 alone: what begins in April keeps them off the other tests' hours.
    const april = { amount: "1", effectiveFrom: "2025-04-01" };
    const stops = [await rate({ scope: "TENANT", ...april }), await cost(april)];
    const codes = ["rate:view_bill", "rate:manage_bill", "rate:manage_cost", "time:reprice"];
    const perms = await f.platform.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
    expect(perms).toHaveLength(codes.length);
    const role = await f.platform.role.create({ data: { tenantId: f.tenantId, name: "Prices" } });
    await f.platform.rolePermission.createMany({ data: perms.map((p) => ({ tenantId: f.tenantId, roleId: role.id, permissionId: p.id })) });
    const { memberId, roleId } = f.seats.employee;
    await f.platform.memberRole.deleteMany({ where: { tenantId: f.tenantId, memberId, roleId } });
    await f.platform.memberRole.create({ data: { tenantId: f.tenantId, memberId, roleId: role.id } });
    await f.platform.memberClient.create({ data: { tenantId: f.tenantId, memberId, clientId: client } });
    const theirs = { tenantId: f.tenantId, actor: actorFor(memberId) };
    const add = (kind: "BILL" | "COST", amount: string) =>
      createRateCard(theirs, { kind, scope: "TENANT", amount, currency: "SEK", effectiveFrom: "2025-03-01", alsoLogged: true });
    // The other client's hours were left, and the answer says that there may be such.
    const price = await add("BILL", "600");
    expect([price.logged, await prices(...hours)]).toEqual([{ ...changed(1), limited: true }, [600, null, null]]);
    const costs = await add("COST", "300");
    expect(costs.logged).toEqual({ ...changed(2), limited: true });
    expect((await Promise.all(hours.map(row))).map((e) => e.costRateCardId)).toEqual([costs.id, null, costs.id]);
    // The owner reaches every client.
    expect(await again(price.id)).toEqual(changed(1));
    expect(await prices(...hours)).toEqual([600, 600, null]);

    // THE LIST: a project's or an agreement's rate is that client's. One for everyone, or for a colleague, is no client's.
    const agreed = async (clientId: string, projectId: string | null): Promise<string> =>
      (
        await f.platform.service.create({
          data: { tenantId: f.tenantId, clientId, projectId, name: "Hosting", kind: "RECURRING", billingInterval: "MONTHLY" },
          select: { id: true },
        })
      ).id;
    const [theClients, theProjects, elsewhere] = [await agreed(client, null), await agreed(client, here), await agreed(other, null)];
    const long = { amount: "1", effectiveFrom: "2024-01-01" };
    const listed = {
      everyone: price,
      colleague: await rate({ scope: "MEMBER", memberId: f.seats.manager.memberId, ...long }),
      project: await rate({ projectId: here, ...long }),
      agreement: await rate({ scope: "SERVICE", serviceId: theClients, ...long }),
      projectsAgreement: await rate({ scope: "SERVICE", serviceId: theProjects, ...long }),
      otherProject: await rate({ projectId: there, ...long }),
      otherAgreement: await rate({ scope: "SERVICE", serviceId: elsewhere, ...long }),
    };
    const seen = async (who: typeof theirs) => {
      const ids = new Set((await listBillRateCards(who)).map((c) => c.id));
      return Object.entries(listed).flatMap(([name, { id }]) => (ids.has(id) ? [name] : []));
    };
    expect(await seen(ctx())).toEqual(Object.keys(listed));
    expect(await seen(theirs)).toEqual(["everyone", "colleague", "project", "agreement", "projectsAgreement"]);
    // A rate for a project within reach says nothing of others: there are none it is for.
    const own = await createRateCard(theirs, {
      kind: "BILL", scope: "PROJECT", projectId: here, amount: "2", currency: "SEK", effectiveFrom: "2024-02-01", alsoLogged: true,
    });
    expect(own.logged).toMatchObject({ limited: false });
    // On one project only, the client's own agreements are not theirs to see (as on the Agreements tab).
    await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId } });
    await f.platform.memberProject.create({ data: { tenantId: f.tenantId, memberId, projectId: here } });
    expect(await seen(theirs)).toEqual(["everyone", "colleague", "project", "projectsAgreement"]);

    for (const { id } of [...Object.values(listed), own, costs, ...stops]) await closeRateCard(ctx(), id, null);
  });

  it("is an administrator's to see, to add and to end; what an hour costs is none of theirs (slice 159, C121 (b))", async () => {
    const admin = { tenantId: f.tenantId, actor: f.seats.admin.actor };
    const p = await project();
    const h = await hour(p, "2026-08-03");
    const { id, logged } = await createRateCard(admin, {
      kind: "BILL", scope: "PROJECT", projectId: p, amount: "950", currency: "SEK", effectiveFrom: "2026-08-01", alsoLogged: true,
    });
    expect([logged, await prices(h)]).toEqual([changed(1), [950]]);
    await closeRateCard(admin, id, "2026-08-31");
    expect((await listBillRateCards(admin, { projectId: p })).map((c) => [Number(c.amount), c.effectiveFrom, c.lastDay])).toEqual([
      [950, "2026-08-01", "2026-08-31"],
    ]);
    expect(await codeOf(listCostRateCards(admin))).toBe("FORBIDDEN");
    expect(await codeOf(createRateCard(admin, { kind: "COST", scope: "TENANT", amount: "400", currency: "SEK", effectiveFrom: "2026-08-01" }))).toBe(
      "FORBIDDEN",
    );
  });

  it("leaves what is billed or marked, a rate set by hand and a deleted hour, and counts the locked it would have changed", async () => {
    const p = await project();
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" });
    const [free, locked, elsewhere, off, byHand, gone] = [
      await hour(p, "2026-08-10"), await hour(p, "2026-08-10"), await hour(p, "2026-08-10"),
      await hour(p, "2026-08-10"), await hour(p, "2026-08-10"), await hour(p, "2026-08-10"),
    ] as const;
    await set(locked, { lockedReason: "INVOICED", lockedAt: new Date() });
    await set(elsewhere, { billedExternallyAt: new Date() });
    await set(off, { writtenOffAt: new Date() });
    await set(byHand, { rateSource: "MANUAL", billRate: "1234", billRateCardId: null });
    await deleteEntry(ctx(), gone);
    const next = await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-08-05", alsoLogged: true });
    expect(next.logged).toEqual({ ...changed(1), skippedLocked: 1 });
    expect(await prices(free, locked, elsewhere, off, byHand, gone)).toEqual([1100, 1000, 1000, 1000, 1234, 1000]);
    // One that is locked and has the rate it should have was not left out of anything.
    await set(free, { lockedReason: "INVOICED", lockedAt: new Date() });
    expect(await again(next.id)).toEqual({ ...NOTHING, skippedLocked: 1 });
    // WHAT THEY COST YOU is another matter: no bill says it, so a billed hour's is put right too.
    const costNow = await cost({ amount: "520", effectiveFrom: "2026-08-10" });
    await again(costNow.id);
    const costsOf = async (...ids: string[]) => (await Promise.all(ids.map(row))).map((e) => e.costRateCardId === costNow.id);
    expect(await costsOf(elsewhere, off, byHand, locked, gone)).toEqual([true, true, true, false, false]);
    expect(await prices(elsewhere, off, byHand)).toEqual([1000, 1000, 1234]);
  });

  it("stops at no number, and can begin on a day", async () => {
    const p = await project();
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-01" });
    const hours: string[] = [];
    for (const day of ["2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06", "2026-08-07"]) hours.push(await hour(p, day));
    const second = await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-08-01" });
    expect(await again(second.id, undefined, 2)).toEqual(changed(5));
    expect(await prices(...hours)).toEqual([1100, 1100, 1100, 1100, 1100]);
    const third = await rate({ projectId: p, amount: "1200", effectiveFrom: "2026-08-01" });
    expect(await again(third.id, "2026-08-06")).toEqual(changed(2));
    expect(await prices(...hours)).toEqual([1100, 1100, 1100, 1200, 1200]);
  });

  it("applies on its last day and not on the one after, and that day can be moved earlier, never later", async () => {
    const p = await project();
    const { id } = await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-08-10" });
    expect(await codeOf(closeRateCard(ctx(), id, "2026-08-09"))).toBe("INVALID_INPUT");
    await closeRateCard(ctx(), id, "2026-08-31");
    const [card] = await listBillRateCards(ctx(), { projectId: p });
    expect([card!.lastDay, card!.effectiveTo]).toEqual(["2026-08-31", "2026-09-01"]);
    expect(await row(await hour(p, "2026-08-31"))).toMatchObject({ rateSource: "PROJECT", billRateCardId: id });
    expect((await row(await hour(p, "2026-09-01"))).rateSource).not.toBe("PROJECT");
    for (const same of ["2026-09-30", "2026-08-31"]) expect(await codeOf(closeRateCard(ctx(), id, same))).toBe("RATE_CARD_IMMUTABLE");
    // Earlier: an hour that has it keeps it, until they are looked up again.
    const late = await hour(p, "2026-08-25");
    await closeRateCard(ctx(), id, "2026-08-20");
    expect([await daysOf(p), await prices(late)]).toEqual([[[1000, "2026-08-10", "2026-08-20"]], [1000]]);
    expect((await again(id)).repriced).toBe(2);
    expect((await row(late)).rateSource).not.toBe("PROJECT");
    // Its first day can be its last.
    const { id: short } = await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-09-10" });
    await closeRateCard(ctx(), short, "2026-09-10");
    expect(await row(await hour(p, "2026-09-10"))).toMatchObject({ billRateCardId: short });
    // Taken back it applies to no day, once and for all, and nothing stands in another's way.
    await closeRateCard(ctx(), short, null);
    expect(await daysOf(p)).toEqual([[1100, "2026-09-10", "2026-09-09"], [1000, "2026-08-10", "2026-08-20"]]);
    for (const day of [null, "2026-09-10"]) expect(await codeOf(closeRateCard(ctx(), short, day))).toBe("RATE_CARD_IMMUTABLE");
    expect(await rate({ projectId: p, amount: "1200", effectiveFrom: "2026-09-10" })).toMatchObject({ tookOver: false, lastDay: null });
    expect((await f.audits("rate_card.closed")).filter((a) => a.targetId === id).map((a) => a.metadata)).toEqual([
      { effectiveTo: "2026-09-01" },
      { effectiveTo: "2026-08-21", was: "2026-09-01" },
    ]);
  });
});

describe("two at once", () => {
  const RATES = () => `rates:${f.tenantId}`;
  /** Somebody else's change of the rates, under way: `change` is theirs, and the second waits for it. */
  const whileTheyChange = <T>(change: (tx: Parameters<Parameters<typeof whileHeld>[0]>[0]) => Promise<unknown>, then: () => Promise<T>) =>
    whileHeld(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${RATES()}))`;
      await change(tx);
    }, then);
  const end = (tx: Parameters<Parameters<typeof whileHeld>[0]>[0], id: string, effectiveTo: string) =>
    tx.rateCard.update({ where: { id }, data: { effectiveTo: new Date(`${effectiveTo}T00:00:00Z`) } });

  it("lets one change of the rates happen at a time, and each goes by what the other left", async () => {
    const p = await project();
    const { id } = await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-10-01" });
    const logged = await hour(p, "2026-10-20");
    // Ended meanwhile, earlier than this one asks for.
    expect(await codeOf(whileTheyChange((tx) => end(tx, id, "2026-10-11"), () => closeRateCard(ctx(), id, "2026-10-31")))).toBe("RATE_CARD_IMMUTABLE");
    // Ended meanwhile, but later than this one asks for: it says what the other left, and not what it had read before.
    const { id: later } = await rate({ projectId: await project(), amount: "1000", effectiveFrom: "2026-10-01" });
    await whileTheyChange((tx) => end(tx, later, "2026-11-01"), () => closeRateCard(ctx(), later, "2026-10-19"));
    expect((await f.audits("rate_card.closed")).filter((a) => a.targetId === later).map((a) => a.metadata)).toEqual([
      { effectiveTo: "2026-10-20", was: "2026-11-01" },
    ]);
    // Its hours looked up again by the end it has now.
    const { id: second } = await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-10-15" });
    expect(await whileTheyChange((tx) => end(tx, second, "2026-10-19"), () => again(second))).toEqual(NOTHING);
    expect(await prices(logged)).toEqual([1000]);
    // One added meanwhile, from an earlier day: taken over from, where it used to be refused as an overlap.
    const added = await whileTheyChange(
      (tx) =>
        tx.rateCard.create({
          data: {
            tenantId: f.tenantId, kind: "BILL", scope: "PROJECT", projectId: p, amount: "5", currency: "SEK",
            effectiveFrom: new Date("2026-10-19T00:00:00Z"), createdByMemberId: f.seats.owner.memberId,
          },
        }),
      () => rate({ projectId: p, amount: "1200", effectiveFrom: "2026-10-20", alsoLogged: true }),
    );
    expect([added.tookOver, added.logged, await prices(logged)]).toEqual([true, changed(1), [1200]]);
  });

  it("gives an hour that was moved to another project meanwhile no price of where it was, and one made not billable none", async () => {
    const [p, q] = [await project(), await project()];
    const [stays, moves, free] = [await hour(p, "2026-10-20"), await hour(p, "2026-10-20"), await hour(p, "2026-10-20")] as const;
    const was = await prices(stays, moves, free);
    const added = await whileHeld(
      async (tx) => {
        await tx.timeEntry.update({ where: { id: moves }, data: { projectId: q } });
        await tx.timeEntry.update({ where: { id: free }, data: { billable: false, billRate: null, currency: null, rateSource: "NONE", billRateCardId: null } });
      },
      () => rate({ projectId: p, amount: "1300", effectiveFrom: "2026-10-01", alsoLogged: true }),
    );
    expect(added.logged).toEqual(changed(1));
    expect(await prices(stays, moves, free)).toEqual([1300, was[1], null]);
  });

  it("keeps the rate an hour was given while somebody put its note right", async () => {
    const p = await project();
    const id = await hour(p, "2026-02-10");
    expect(await prices(id)).toEqual([null]);
    const { id: card } = await rate({ projectId: p, amount: "1400", effectiveFrom: "2026-02-01" });
    await whileHeld(
      (tx) => tx.timeEntry.update({ where: { id }, data: { billRate: "77", currency: "SEK", rateSource: "PROJECT", billRateCardId: card } }),
      () => updateEntry(ctx(), id, { description: "Better words", durationText: "2h" }),
    );
    expect(await prices(id)).toEqual([77]);
  });

  it("begins again when the database ends it to undo a deadlock, and leaves one rate behind", async () => {
    const lock = (tx: Parameters<Parameters<typeof whileHeld>[0]>[0], id: string) =>
      tx.$queryRaw`SELECT id FROM time_entry WHERE id = ${id} FOR UPDATE`;
    // The database ends the side that has waited a second when it looks and sees the circle:
    // the rate, which waited first. On a machine so busy that the holder asked later than that
    // it is the holder, nothing has been shown, and the race is run again.
    const race = async (left: number) => {
      const p = await project();
      const [low, high] = [await hour(p, "2026-10-20"), await hour(p, "2026-10-21")].sort() as [string, string];
      let theirs: Parameters<Parameters<typeof whileHeld>[0]>[0];
      let holderEnded = false;
      try {
        // It has the lower one and waits for the higher; then the holder of that asks for the lower.
        const added = await whileHeld(
          (tx) => lock((theirs = tx), high),
          () => rate({ projectId: p, amount: "1500", effectiveFrom: "2026-10-01", alsoLogged: true }),
          () =>
            lock(theirs, low).catch((e: unknown) => {
              holderEnded = true;
              throw e;
            }),
        );
        return { p, low, high, added };
      } catch (e) {
        if (!holderEnded || left === 0) throw e;
        return race(left - 1);
      }
    };
    const { p, low, high, added } = await race(3);
    expect(added.logged).toEqual(changed(2));
    expect(await prices(low, high)).toEqual([1500, 1500]);
    expect(await daysOf(p)).toEqual([[1500, "2026-10-01", null]]);
    expect((await f.audits("rate_card.created")).filter((a) => (a.metadata as { projectId?: string }).projectId === p)).toHaveLength(1);
  });
});

describe("an hour that is put right", () => {
  it("keeps the rate it was logged at until its work or its day is another", async () => {
    const p = await project();
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-09-01" });
    const costThen = await cost({ amount: "600", effectiveFrom: "2026-09-01" });
    const id = await hour(p, "2026-09-10");
    // Both changed since, from a day before it, and given to no logged hour.
    await rate({ projectId: p, amount: "1100", effectiveFrom: "2026-09-05" });
    const costNow = await cost({ amount: "650", effectiveFrom: "2026-09-05" });
    await rate({ scope: "SERVICE", serviceId: care, amount: "1300", effectiveFrom: "2026-09-01" });
    const after = async (patch: Parameters<typeof updateEntry>[2]) => {
      await updateEntry(ctx(), id, patch);
      const e = await row(id);
      return [e.billRate === null ? null : Number(e.billRate), e.costRateCardId === costThen.id ? "then" : e.costRateCardId === costNow.id ? "now" : "none"];
    };
    expect(await after({ description: "Better words" })).toEqual([1000, "then"]);
    expect(await after({ durationText: "2h" })).toEqual([1000, "then"]);
    // For the agreement: another price. What it costs you is about the member and the day.
    expect(await after({ serviceId: care })).toEqual([1300, "then"]);
    expect(await after({ description: "Words" })).toEqual([1300, "then"]);
    expect(await after({ serviceId: null })).toEqual([1100, "then"]);
    expect(await after({ billable: false })).toEqual([null, "then"]);
    expect(await after({ billable: true })).toEqual([1100, "then"]);
    expect(await after({ startedAt: new Date("2026-09-12T08:00:00Z"), stoppedAt: new Date("2026-09-12T09:00:00Z") })).toEqual([1100, "now"]);
  });

  it("is given one when it has none", async () => {
    const p = await project();
    const id = await hour(p, "2026-05-10");
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-05-01" });
    expect(await prices(id)).toEqual([null]);
    // One that was billed without a price keeps having none.
    const billed = await hour(p, "2026-04-28");
    await set(billed, { billedExternallyAt: new Date() });
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-04-20" });
    await updateEntry(ctx(), billed, { description: "Better words" });
    expect(await prices(billed)).toEqual([null]);
    await updateEntry(ctx(), id, { description: "Better words" });
    expect(await prices(id)).toEqual([1000]);
  });

  it("stays on its day, and so at its rate, when the member has moved to another time zone since", async () => {
    const p = await project();
    await rate({ projectId: p, amount: "1000", effectiveFrom: "2026-10-01" });
    // For a day, without a clock: it begins at that day's midnight, which in New York is the day before.
    const id = await hour(p, "2026-10-01");
    const read = () => f.platform.timeEntry.findUniqueOrThrow({ where: { id }, select: { localDate: true, timezone: true } });
    const was = await read();
    const zone = (timezone: string | null) => f.platform.member.update({ where: { id: f.seats.owner.memberId }, data: { timezone } });
    await zone("America/New_York");
    try {
      await updateEntry(ctx(), id, { description: "Better words", durationText: "2h" });
      expect([await read(), await prices(id)]).toEqual([was, [1000]]);
      // A start that is moved is read where they are now, and the row says where that was.
      await updateEntry(ctx(), id, { startedAt: new Date("2026-10-03T02:00:00Z"), stoppedAt: new Date("2026-10-03T03:00:00Z") });
      expect(await read()).toEqual({ localDate: new Date("2026-10-02T00:00:00Z"), timezone: "America/New_York" });
    } finally {
      await zone(null);
    }
  });
});

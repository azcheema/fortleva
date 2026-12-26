import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AuthzError } from "@/authz/errors";
import { DomainError } from "@/lib/domain-error";
import { addSeconds, dateColumn, floorToSecond, isoDateOf, localClock, localTimeInstant, secondsBetween } from "@/lib/duration";
import { setupTenant } from "@/members/dbtest-fixture";

import {
  UNCONFIRMED_SHOWN,
  acknowledgeNotice,
  addShift,
  changeShift,
  deleteShift,
  getCurrentShift,
  getNoticeStatus,
  listMyShifts,
  listTeamShiftTotals,
  listUnconfirmedShifts,
  resetTimeDefaultsMemo,
  settleMember,
  settleMemberOnce,
  settleTenant,
} from "./index";

/**
 * The working-time record put right by hand (slice 145), against the real
 * database and its own rules: a forgotten clock-out answered on any later day,
 * breaks, a day nobody clocked, a shift that never was, who may do it to
 * somebody else's, and the trail each of them leaves. Then the automatic close,
 * which once could not end a shift and shut its member out of the app.
 *
 * Every day here is a fixed one long past, each test's own. What each rule for
 * the times says is `shift-times.test.ts`'s.
 */

const ZONE = "Europe/Stockholm";
const at = (day: string, clock: string): Date => localTimeInstant(day, clock, ZONE);

let f: Awaited<ReturnType<typeof setupTenant>>;
type Who = "owner" | "manager" | "admin" | "employee";
const ctx = (who: Who) => ({ tenantId: f.tenantId, actor: f.seats[who].actor });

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

/** A shift as the clock, or its automatic close, would have left it. */
async function plant(
  who: Who,
  day: string,
  start: string,
  end: string | null,
  o: { endDay?: string; breaks?: [string, string | null][]; forgotten?: boolean } = {},
): Promise<string> {
  const startedAt = at(day, start);
  const stoppedAt = end === null ? null : at(o.endDay ?? day, end);
  const breaks = (o.breaks ?? []).map(([a, b]) => ({ startedAt: at(day, a), stoppedAt: b === null ? null : at(day, b) }));
  const onBreak = breaks.reduce((s, b) => s + (b.stoppedAt ? secondsBetween(b.startedAt, b.stoppedAt) : 0), 0);
  const mine = { tenantId: f.tenantId, memberId: f.seats[who].memberId };
  const { id } = await f.platform.shift.create({
    data: {
      ...mine,
      startedAt,
      stoppedAt,
      workedSeconds: stoppedAt === null ? null : secondsBetween(startedAt, stoppedAt) - onBreak,
      timezone: ZONE,
      localDate: dateColumn(day),
      ...(o.forgotten ? { needsReview: true, reviewReason: "AUTO_STOPPED" as const } : {}),
    },
    select: { id: true },
  });
  for (const b of breaks) {
    await f.platform.shiftBreak.create({
      data: {
        ...mine,
        shiftId: id,
        ...b,
        durationSeconds: b.stoppedAt === null ? null : secondsBetween(b.startedAt, b.stoppedAt),
      },
    });
  }
  return id;
}

const HOUR = 3600;
/** One of today's, on UTC's clock, so that it stands the same at any hour these tests run: from and to so many hours ago. */
async function plantAgo(who: Who, from: number, to: number | null): Promise<{ id: string; startedAt: Date }> {
  const now = floorToSecond(new Date());
  const startedAt = addSeconds(now, -from * HOUR);
  const { id } = await f.platform.shift.create({
    data: {
      tenantId: f.tenantId,
      memberId: f.seats[who].memberId,
      startedAt,
      ...(to === null ? {} : { stoppedAt: addSeconds(now, -to * HOUR), workedSeconds: (from - to) * HOUR }),
      timezone: "UTC",
      localDate: dateColumn(isoDateOf(startedAt)),
    },
    select: { id: true },
  });
  return { id, startedAt };
}
/** What a person types to say an instant, on UTC's clock. */
const typedAs = (i: Date) => ({ day: isoDateOf(i), clock: localClock(i, "UTC") });

const clock = (d: Date | null): string | null => (d === null ? null : localClock(d, ZONE));

/** What the database holds of it, as a person would say it. */
async function row(id: string) {
  const s = await f.platform.shift.findUniqueOrThrow({
    where: { id },
    include: { breaks: { orderBy: { startedAt: "asc" } } },
  });
  return {
    day: isoDateOf(s.localDate),
    from: clock(s.startedAt),
    to: clock(s.stoppedAt),
    minutes: s.workedSeconds === null ? null : s.workedSeconds / 60,
    breaks: s.breaks.map((b) => [clock(b.startedAt), clock(b.stoppedAt), b.durationSeconds === null ? null : b.durationSeconds / 60]),
    unconfirmed: s.needsReview,
    reason: s.reviewReason,
    deleted: s.deletedAt !== null,
  };
}

const breakIds = async (shiftId: string): Promise<string[]> =>
  (await f.platform.shiftBreak.findMany({ where: { shiftId }, orderBy: { startedAt: "asc" }, select: { id: true } })).map((b) => b.id);

const trail = async (id: string) =>
  (await f.platform.auditEvent.findMany({ where: { tenantId: f.tenantId, targetId: id }, orderBy: { createdAt: "asc" } })).map((a) => ({
    action: a.action,
    by: a.actorId,
    ...(a.metadata as Record<string, unknown>),
  }));

const agree = async (who: Who) => acknowledgeNotice(ctx(who), (await getNoticeStatus(ctx(who))).notice!.id);

const preference = (key: string, value: boolean | number) =>
  f.platform.tenantPreference.upsert({
    where: { tenantId_key: { tenantId: f.tenantId, key } },
    create: { tenantId: f.tenantId, key, value },
    update: { value },
  });
const noPreference = (key: string) => f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId, key } });

beforeAll(async () => {
  resetTimeDefaultsMemo();
  f = await setupTenant("shedit");
}, 60_000);

afterAll(async () => {
  const db = f.platform;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.time_maintenance', 'on', true)`;
    await tx.$executeRaw`SELECT set_config('app.time_lock_bypass', 'on', true)`;
    await tx.timeEntry.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.shiftBreak.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.shift.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNoticeAcknowledgment.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.staffNotice.deleteMany({ where: { tenantId: f.tenantId } });
    await tx.workType.deleteMany({ where: { tenantId: f.tenantId } });
  });
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  resetTimeDefaultsMemo();
  await f.cleanup();
}, 60_000);

describe("a forgotten clock-out", () => {
  it("waits for its own member, however old it is, the latest first and the rest counted", async () => {
    const days = ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-12", "2026-10-13"];
    for (const day of days) await plant("admin", day, "08:00", "22:00", { forgotten: true });
    await plant("admin", "2026-10-14", "08:00", "17:00");
    await deleteShift(ctx("admin"), await plant("admin", "2026-10-15", "08:00", "22:00", { forgotten: true }));
    const waiting = await listUnconfirmedShifts(ctx("admin"));
    expect(waiting.total).toBe(7);
    expect(waiting.shifts.map((s) => isoDateOf(s.localDate))).toEqual(days.toReversed().slice(0, UNCONFIRMED_SHOWN));
    expect(await listUnconfirmedShifts(ctx("owner"))).toEqual({ shifts: [], total: 0 });
  });

  it("is put right on any later day, and the trail keeps what it said before", async () => {
    const id = await plant("employee", "2026-11-02", "08:00", "22:00", { forgotten: true, breaks: [["12:00", "12:30"]] });
    expect((await listUnconfirmedShifts(ctx("employee"))).total).toBe(1);
    const answer = await changeShift(ctx("employee"), id, { end: "16:45" });
    expect(answer.stoppedAt).toEqual(at("2026-11-02", "16:45"));
    expect(await row(id)).toEqual({
      day: "2026-11-02",
      from: "08:00",
      to: "16:45",
      minutes: 8 * 60 + 15,
      breaks: [["12:00", "12:30", 30]],
      unconfirmed: false,
      reason: null,
      deleted: false,
    });
    expect((await listUnconfirmedShifts(ctx("employee"))).total).toBe(0);
    const breaks = [[at("2026-11-02", "12:00").toISOString(), at("2026-11-02", "12:30").toISOString()]];
    const startedAt = at("2026-11-02", "08:00").toISOString();
    expect(await trail(id)).toEqual([
      {
        action: "shift.updated",
        by: f.seats.employee.memberId,
        fields: ["stoppedAt"],
        confirmed: true,
        from: { startedAt, stoppedAt: at("2026-11-02", "22:00").toISOString(), breaks },
        to: { startedAt, stoppedAt: at("2026-11-02", "16:45").toISOString(), breaks },
      },
    ]);
  });

  it("is confirmed as it stands, and only once", async () => {
    const id = await plant("employee", "2026-11-03", "08:00", "22:00", { forgotten: true });
    // The same button pressed twice, or on two pages.
    const both = await Promise.all([changeShift(ctx("employee"), id, {}), changeShift(ctx("employee"), id, {})]);
    expect(both.map((s) => s.needsReview)).toEqual([false, false]);
    await changeShift(ctx("employee"), id, { end: "22:00" });
    expect(await row(id)).toMatchObject({ from: "08:00", to: "22:00", minutes: 14 * 60, unconfirmed: false, reason: null });
    expect(await trail(id)).toEqual([{ action: "shift.updated", by: f.seats.employee.memberId, fields: [], confirmed: true }]);
  });

  it("goes on waiting for its end when only a break was put into it", async () => {
    // From a page drawn before the system closed it, where it still said "clocked in".
    const id = await plant("employee", "2026-11-13", "08:00", "22:00", { forgotten: true });
    await changeShift(ctx("employee"), id, { breaks: [{ start: "12:00", end: "12:30" }] });
    expect(await row(id)).toMatchObject({ minutes: 13 * 60 + 30, breaks: [["12:00", "12:30", 30]], unconfirmed: true, reason: "AUTO_STOPPED" });
    await changeShift(ctx("employee"), id, { start: "07:45" });
    expect((await row(id)).unconfirmed).toBe(true);
    // Its own end, said once more, is an answer.
    await changeShift(ctx("employee"), id, { end: "22:00" });
    expect(await row(id)).toMatchObject({ from: "07:45", to: "22:00", unconfirmed: false, reason: null });
    expect((await trail(id)).map((t) => [(t as { fields?: unknown }).fields, (t as { confirmed?: unknown }).confirmed])).toEqual([
      [["breaks"], false],
      [["startedAt"], false],
      [[], true],
    ]);
  });

  it("is named to whoever reads the team's days until its member has answered", async () => {
    const id = await plant("employee", "2026-11-04", "08:00", "22:00", { forgotten: true });
    await plant("employee", "2026-11-04", "22:30", "23:00");
    const theDay = async () =>
      (await listTeamShiftTotals(ctx("manager"), { from: "2026-11-04", to: "2026-11-04" })).map((t) => [t.memberId, t.shifts, t.unconfirmed]);
    expect(await theDay()).toEqual([[f.seats.employee.memberId, 2, 1]]);
    await changeShift(ctx("employee"), id, {});
    expect(await theDay()).toEqual([[f.seats.employee.memberId, 2, 0]]);
  });
});

describe("a shift put right", () => {
  it("moves with its breaks wherever they go", async () => {
    const id = await plant("employee", "2026-11-05", "08:00", "17:00", { breaks: [["12:00", "12:30"]] });
    const [lunch] = await breakIds(id);
    const moved = async (start: string, end: string, from: string, to: string) => {
      await changeShift(ctx("employee"), id, { start, end, breaks: [{ id: lunch!, start: from, end: to }] });
      return row(id);
    };
    // Wholly before where it stood, wholly after, and in part over it: the
    // database refuses a break outside its shift at every step on the way.
    expect(await moved("04:00", "07:00", "05:00", "05:15")).toMatchObject({ from: "04:00", to: "07:00", minutes: 165, breaks: [["05:00", "05:15", 15]] });
    expect(await moved("18:00", "22:00", "20:00", "20:20")).toMatchObject({ from: "18:00", to: "22:00", minutes: 220, breaks: [["20:00", "20:20", 20]] });
    expect(await moved("16:00", "19:00", "16:30", "17:00")).toMatchObject({ from: "16:00", to: "19:00", minutes: 150, breaks: [["16:30", "17:00", 30]] });
    expect(await breakIds(id)).toEqual([lunch]);
  });

  it("has a break added, one changed and one taken away in one go", async () => {
    const id = await plant("employee", "2026-11-06", "08:00", "17:00", {
      breaks: [
        ["09:30", "09:45"],
        ["12:00", "12:30"],
      ],
    });
    const [coffee, lunch] = await breakIds(id);
    await changeShift(ctx("employee"), id, {
      removed: [coffee!],
      breaks: [{ id: lunch!, end: "13:00" }, { start: "15:00", end: "15:10" }],
    });
    expect(await row(id)).toMatchObject({
      from: "08:00",
      to: "17:00",
      minutes: 9 * 60 - 70,
      breaks: [
        ["12:00", "13:00", 60],
        ["15:00", "15:10", 10],
      ],
    });
    const after = await breakIds(id);
    expect(after[0]).toBe(lunch);
    expect(after).not.toContain(coffee);
    expect((await trail(id)).map((t) => [t.action, (t as { fields?: unknown }).fields])).toEqual([["shift.updated", ["breaks"]]]);
  });

  it("moves to the day it was worked, breaks and all", async () => {
    const id = await plant("employee", "2026-12-02", "08:00", "17:00", { breaks: [["12:00", "12:30"]] });
    await changeShift(ctx("employee"), id, { day: "2026-12-01" });
    expect(await row(id)).toMatchObject({ day: "2026-12-01", from: "08:00", to: "17:00", minutes: 510, breaks: [["12:00", "12:30", 30]] });
    expect((await listMyShifts(ctx("employee"), { from: "2026-12-01", to: "2026-12-01" })).map((s) => s.stoppedAt)).toEqual([at("2026-12-01", "17:00")]);
    // Over midnight: it began ten minutes before the day it stood on, and ended when it ended.
    await changeShift(ctx("employee"), id, { day: "2026-11-30", start: "23:50", end: "06:00", removed: await breakIds(id) });
    expect(await row(id)).toMatchObject({ day: "2026-11-30", from: "23:50", to: "06:00", minutes: 370, breaks: [] });
  });

  it("has its start put right while it is still open, never a day away, and is never ended this way", async () => {
    const { id, startedAt } = await plantAgo("manager", 2, null);
    expect(await codeOf(changeShift(ctx("manager"), id, { end: "23:59" }))).toBe("INVALID_INPUT");
    const hourBefore = typedAs(addSeconds(startedAt, -HOUR));
    const changed = await changeShift(ctx("manager"), id, { day: hourBefore.day, start: hourBefore.clock });
    expect(typedAs(changed.startedAt)).toEqual(hourBefore);
    expect(isoDateOf(changed.localDate)).toBe(hourBefore.day);
    expect(changed.stoppedAt).toBeNull();
    expect(changed.workedSeconds).toBeNull();
    const dayBefore = typedAs(addSeconds(startedAt, -24 * HOUR));
    expect(await codeOf(changeShift(ctx("manager"), id, { day: dayBefore.day, start: dayBefore.clock }))).toBe("SHIFT_TOO_LONG");
    // Nobody else learns that somebody is clocked in: not from an id either.
    expect(await codeOf(changeShift(ctx("owner"), id, { start: "00:01" }))).toBe("SHIFT_CHANGED");
    expect(await codeOf(changeShift(ctx("owner"), id, {}))).toBe("SHIFT_CHANGED");
    expect(await codeOf(deleteShift(ctx("owner"), id))).toBe("SHIFT_CHANGED");
    expect(await codeOf(deleteShift(ctx("manager"), id))).toBe("INVALID_INPUT");
    await f.platform.shift.delete({ where: { id } });
  });

  it("does not tell a colleague that its member is clocked in, by what it stands in the way of", async () => {
    const done = await plantAgo("employee", 5, 4);
    const open = await plantAgo("employee", 2, null);
    const { clock: anHourAgo } = typedAs(addSeconds(new Date(), -HOUR));
    // Its member is told: the time would be counted twice.
    expect(await codeOf(changeShift(ctx("employee"), done.id, { end: anHourAgo }))).toBe("SHIFT_OVERLAP");
    // Somebody else is not, and what they did stands in the trail.
    expect(await codeOf(changeShift(ctx("manager"), done.id, { end: anHourAgo }))).toBe("resolved");
    // Asking without changing anything stands there too.
    await changeShift(ctx("manager"), done.id, {});
    expect((await trail(done.id)).map((t) => [t.action, t.by, (t as { fields?: unknown }).fields])).toEqual([
      ["shift.edited_by_other", f.seats.manager.memberId, ["stoppedAt"]],
      ["shift.edited_by_other", f.seats.manager.memberId, []],
    ]);
    await f.platform.shift.deleteMany({ where: { id: { in: [done.id, open.id] } } });
  });

  it("never covers another shift's time; the seconds a clock keeps may meet", async () => {
    const morning = await plant("employee", "2026-11-09", "08:00", "12:00");
    const id = await plant("employee", "2026-11-09", "13:00", "17:00");
    expect(await codeOf(changeShift(ctx("employee"), id, { start: "11:59" }))).toBe("SHIFT_OVERLAP");
    expect(await codeOf(changeShift(ctx("employee"), morning, { end: "13:01" }))).toBe("SHIFT_OVERLAP");
    expect((await row(id)).from).toBe("13:00");
    // Clocked out at 12:00:40 and typed as "12:00": the same minute.
    await f.platform.shift.update({
      where: { id: morning },
      data: { stoppedAt: addSeconds(at("2026-11-09", "12:00"), 40), workedSeconds: 4 * 3600 + 40 },
    });
    await changeShift(ctx("employee"), id, { start: "12:00" });
    expect(await row(id)).toMatchObject({ from: "12:00", to: "17:00", minutes: 300 });
    // Two that stand over each other already: a break is no new quarrel, a longer day is.
    const over = await plant("employee", "2026-11-09", "16:00", "18:00");
    await changeShift(ctx("employee"), over, { breaks: [{ start: "17:30", end: "17:40" }] });
    expect(await row(over)).toMatchObject({ minutes: 110 });
    expect(await codeOf(changeShift(ctx("employee"), over, { end: "18:30" }))).toBe("SHIFT_OVERLAP");
    // A deleted one is in nobody's way.
    await deleteShift(ctx("employee"), over);
    await changeShift(ctx("employee"), id, { end: "18:00" });
    expect((await row(id)).to).toBe("18:00");
  });

  it("writes nothing it refuses", async () => {
    const id = await plant("employee", "2026-11-10", "08:00", "17:00", { breaks: [["12:00", "12:30"]], forgotten: true });
    const before = await row(id);
    const [lunch] = await breakIds(id);
    expect(await codeOf(changeShift(ctx("employee"), id, { end: "12:15" }))).toBe("BREAK_OUT_OF_BOUNDS");
    expect(await codeOf(changeShift(ctx("employee"), id, { breaks: [{ start: "12:10", end: "12:20" }] }))).toBe("BREAK_INVALID");
    expect(await codeOf(changeShift(ctx("employee"), id, { end: "08:00" }))).toBe("SHIFT_SPAN_INVALID");
    // A break somebody took away on another page meanwhile.
    const gone = "0193b5a0-0000-7000-8000-000000000000";
    expect(await codeOf(changeShift(ctx("employee"), id, { breaks: [{ id: gone, end: "12:20" }] }))).toBe("SHIFT_CHANGED");
    expect(await codeOf(changeShift(ctx("employee"), gone, {}))).toBe("SHIFT_CHANGED");
    expect(await row(id)).toEqual(before);
    expect(await breakIds(id)).toEqual([lunch]);
    expect(await trail(id)).toEqual([]);
    await changeShift(ctx("employee"), id, {});
  });

  it("starts from what the shift says once its turn has come, not from what it said when it was asked", async () => {
    const id = await plant("employee", "2026-11-27", "08:00", "17:00");
    const line = `${f.tenantId}:${f.seats.employee.memberId}`;
    let late: Promise<unknown> = Promise.resolve();
    // Another page of theirs is saving an earlier end while this one saves a later start.
    await f.platform.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${line}))`;
      late = changeShift(ctx("employee"), id, { start: "09:00" });
      await new Promise((r) => setTimeout(r, 600));
      await tx.shift.update({ where: { id }, data: { stoppedAt: at("2026-11-27", "15:00"), workedSeconds: 7 * 3600 } });
    });
    await late;
    expect(await row(id)).toMatchObject({ from: "09:00", to: "15:00", minutes: 360 });
  });

  it("is another member's to change only with the right to, and says whose it was", async () => {
    const id = await plant("employee", "2026-11-11", "08:00", "17:00", { forgotten: true });
    const ownersOwn = await plant("owner", "2026-11-11", "08:00", "17:00");
    expect(await codeOf(changeShift(ctx("employee"), ownersOwn, { end: "18:00" }))).toBe("FORBIDDEN");
    expect(await codeOf(changeShift(ctx("admin"), id, {}))).toBe("FORBIDDEN");
    expect(await codeOf(deleteShift(ctx("admin"), id))).toBe("FORBIDDEN");
    expect((await row(id)).unconfirmed).toBe(true);

    await changeShift(ctx("manager"), id, { end: "16:00" });
    expect(await row(id)).toMatchObject({ to: "16:00", minutes: 480, unconfirmed: false });
    expect(await trail(id)).toEqual([
      expect.objectContaining({
        action: "shift.edited_by_other",
        by: f.seats.manager.memberId,
        memberId: f.seats.employee.memberId,
        fields: ["stoppedAt"],
        confirmed: true,
      }),
    ]);
  });
});

describe("a day nobody clocked", () => {
  const typed = (day: string, start: string, end: string, breaks: { start: string; end: string }[] = []) => ({ day, start, end, breaks });

  it("waits for the notice to staff, as the clock does", async () => {
    expect(await codeOf(addShift(ctx("employee"), typed("2026-11-12", "08:00", "17:00")))).toBe("NOTICE_UNACKNOWLEDGED");
    await agree("employee");
    expect(await codeOf(addShift(ctx("employee"), typed("2026-11-12", "08:00", "17:00")))).toBe("resolved");
  });

  it("is added in whole, over midnight too, and is there for its member and in the trail", async () => {
    const night = await addShift(ctx("employee"), typed("2026-11-16", "22:00", "06:00", [{ start: "01:30", end: "02:00" }]));
    expect(await row(night.id)).toEqual({
      day: "2026-11-16",
      from: "22:00",
      to: "06:00",
      minutes: 7 * 60 + 30,
      breaks: [["01:30", "02:00", 30]],
      unconfirmed: false,
      reason: null,
      deleted: false,
    });
    expect(night.stoppedAt).toEqual(at("2026-11-17", "06:00"));
    expect(night.breaks.map((b) => b.startedAt)).toEqual([at("2026-11-17", "01:30")]);
    expect((await listMyShifts(ctx("employee"), { from: "2026-11-16", to: "2026-11-16" })).map((s) => s.id)).toEqual([night.id]);
    expect(await trail(night.id)).toEqual([
      {
        action: "shift.created",
        by: f.seats.employee.memberId,
        to: {
          startedAt: at("2026-11-16", "22:00").toISOString(),
          stoppedAt: at("2026-11-17", "06:00").toISOString(),
          breaks: [[at("2026-11-17", "01:30").toISOString(), at("2026-11-17", "02:00").toISOString()]],
        },
      },
    ]);
  });

  it("is refused over another shift, twice, in the future, and where the workspace keeps no shifts", async () => {
    const day = "2026-11-18";
    await addShift(ctx("employee"), typed(day, "08:00", "12:00"));
    expect(await codeOf(addShift(ctx("employee"), typed(day, "11:30", "15:00")))).toBe("SHIFT_OVERLAP");
    expect(await codeOf(addShift(ctx("employee"), typed(day, "08:00", "12:00")))).toBe("SHIFT_OVERLAP");
    // Two pressed at once: one is stored.
    const twice = await Promise.all([1, 2].map(() => codeOf(addShift(ctx("employee"), typed(day, "13:00", "17:00")))));
    expect(twice.toSorted()).toEqual(["SHIFT_OVERLAP", "resolved"]);
    expect(await codeOf(addShift(ctx("employee"), typed(day, "18:00", "19:00", [{ start: "18:50", end: "19:10" }])))).toBe("BREAK_OUT_OF_BOUNDS");
    const later = isoDateOf(new Date(Date.now() + 2 * 86_400_000));
    expect(await codeOf(addShift(ctx("employee"), typed(later, "08:00", "12:00")))).toBe("SHIFT_IN_FUTURE");
    await preference("time.shiftsEnabled", false);
    expect(await codeOf(addShift(ctx("employee"), typed(day, "20:00", "21:00")))).toBe("SHIFTS_DISABLED");
    await noPreference("time.shiftsEnabled");
    expect((await listMyShifts(ctx("employee"), { from: day, to: day })).map((s) => clock(s.startedAt))).toEqual(["08:00", "13:00"]);
  });
});

describe("a shift that never was", () => {
  it("is taken away with its times in the trail, once, by its member or somebody with the right to", async () => {
    const id = await plant("employee", "2026-11-19", "08:00", "17:00", { breaks: [["12:00", "12:30"]] });
    const other = await plant("employee", "2026-11-20", "08:00", "17:00");
    await deleteShift(ctx("employee"), id);
    expect((await row(id)).deleted).toBe(true);
    expect(await listMyShifts(ctx("employee"), { from: "2026-11-19", to: "2026-11-19" })).toEqual([]);
    expect(await codeOf(deleteShift(ctx("employee"), id))).toBe("SHIFT_CHANGED");
    expect(await codeOf(changeShift(ctx("employee"), id, {}))).toBe("SHIFT_CHANGED");
    expect(await trail(id)).toEqual([
      {
        action: "shift.deleted",
        by: f.seats.employee.memberId,
        from: {
          startedAt: at("2026-11-19", "08:00").toISOString(),
          stoppedAt: at("2026-11-19", "17:00").toISOString(),
          breaks: [[at("2026-11-19", "12:00").toISOString(), at("2026-11-19", "12:30").toISOString()]],
        },
      },
    ]);
    await deleteShift(ctx("manager"), other);
    expect(await trail(other)).toEqual([
      expect.objectContaining({ action: "shift.deleted", by: f.seats.manager.memberId, memberId: f.seats.employee.memberId }),
    ]);
  });
});

describe("the automatic close", () => {
  it("ends a shift with its last break when the workspace's hours were made fewer", async () => {
    await preference("time.shiftAutoStopHours", 4);
    // Six hours in, one break from the fourth hour to the fifth: the cap lies inside it.
    const id = await plant("owner", "2026-11-23", "08:00", null, { breaks: [["11:30", "13:00"]] });
    expect(await settleMember(f.tenantId, f.seats.owner.memberId)).toEqual({ autoStoppedEntries: 0, autoStoppedShifts: 1 });
    expect(await row(id)).toMatchObject({ from: "08:00", to: "13:00", minutes: 210, breaks: [["11:30", "13:00", 90]], unconfirmed: true, reason: "AUTO_STOPPED" });
    expect((await getCurrentShift(ctx("owner"))).shift).toBeNull();
  });

  it("ends a break somebody is still on, and drops one that began once the shift is held to have ended", async () => {
    const onIt = await plant("owner", "2026-11-24", "08:00", null, { breaks: [["11:00", null]] });
    await settleMember(f.tenantId, f.seats.owner.memberId);
    expect(await row(onIt)).toMatchObject({ to: "12:00", minutes: 180, breaks: [["11:00", "12:00", 60]] });
    const after = await plant("owner", "2026-11-25", "08:00", null, { breaks: [["12:00", null]] });
    await settleMember(f.tenantId, f.seats.owner.memberId);
    expect(await row(after)).toMatchObject({ to: "12:00", minutes: 240, breaks: [] });
    await noPreference("time.shiftAutoStopHours");
  });

  it("never shuts anybody out: a timer it cannot end is logged, and the others' are ended", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const runningSince = async (who: Who) =>
      f.platform.timeEntry.create({
        data: {
          tenantId: f.tenantId,
          memberId: f.seats[who].memberId,
          startedAt: at("2026-11-26", "08:00"),
          timezone: ZONE,
          localDate: dateColumn("2026-11-26"),
          entryMode: "TIMER",
          billable: false,
          description: `${who}'s`,
        },
        select: { id: true },
      });
    // A row the database lets nobody change: what "could not end it" was made of.
    const stuck = await runningSince("employee");
    await f.platform.timeEntry.update({ where: { id: stuck.id }, data: { lockedAt: new Date(), lockedReason: "APPROVED" } });
    const fine = await runningSince("owner");

    await expect(settleMember(f.tenantId, f.seats.employee.memberId)).rejects.toThrow(/ENTRY_LOCKED/);
    expect(await settleMemberOnce(f.tenantId, f.seats.employee.memberId)).toEqual({ autoStoppedEntries: 0, autoStoppedShifts: 0 });
    // Every page reads the clock through it.
    expect((await getCurrentShift(ctx("employee"))).shift).toBeNull();
    expect(await settleTenant(f.tenantId)).toEqual({ autoStoppedEntries: 1, autoStoppedShifts: 0, failed: 1 });
    expect((await f.platform.timeEntry.findUniqueOrThrow({ where: { id: fine.id } })).reviewReason).toBe("AUTO_STOPPED");
    const said = quiet.mock.calls.map((c) => String(c[0]));
    expect(said.length).toBeGreaterThanOrEqual(2);
    expect(said.every((line) => line.startsWith("[time] a member's running time could not be settled ("))).toBe(true);
    quiet.mockRestore();
  });
});

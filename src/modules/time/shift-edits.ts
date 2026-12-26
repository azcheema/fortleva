import { randomUUID } from "node:crypto";

import { record } from "@/audit/record";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { fail } from "@/lib/domain-error";
import { localDateColumn, secondsBetween } from "@/lib/duration";

import { ensureTimeDefaults } from "./bootstrap";
import { LOCKED_TX, guarded, lockMember, principalOf, resolveZone, type TimeCtx } from "./ctx";
import { assertNoticeAcknowledged } from "./notice";
import { settleMemberOnce } from "./settle";
import { changedShift, changesNothing, typedShift, type BreakTimes, type ShiftChange, type ShiftTimes } from "./shift-times";
import { shiftSelect, type ShiftRow } from "./shifts";

/**
 * THE WORKING-TIME RECORD PUT RIGHT BY HAND (slice 145; OPEN_QUESTIONS C117
 * (g)): a forgotten clock-out, a break nobody clocked, a day clocked by nobody,
 * a shift that never was. On any day, however long ago: the monthly statement
 * is made of these rows, and one that is wrong has to be able to become right.
 *
 * The rules for the times are pure and stand in `shift-times.ts`, which the
 * dialog runs as well. What stands here is what they cannot see: who may, the
 * member's other shifts, and the order the database's own two guards ask for.
 * Every change keeps what the shift said before in the audit trail.
 */

const trail = (s: ShiftTimes) => ({
  startedAt: s.startedAt.toISOString(),
  stoppedAt: s.stoppedAt?.toISOString() ?? null,
  breaks: s.breaks.map((b) => [b.startedAt.toISOString(), b.stoppedAt?.toISOString() ?? null]),
});

const same = (a: Date | null, b: Date | null): boolean => (a?.getTime() ?? null) === (b?.getTime() ?? null);
const sameTimes = (a: BreakTimes, b: BreakTimes): boolean => same(a.startedAt, b.startedAt) && same(a.stoppedAt, b.stoppedAt);

/**
 * The shift, read again once nobody else can change it.
 *
 * Somebody else's OPEN shift is answered like one that is not there: whether a
 * colleague is clocked in right now is nobody's to know (SECURITY.md §9.7.2).
 */
async function lockedShift(
  tx: TenantDb,
  ctx: TimeCtx,
  shiftId: string,
  ofAnybody: "time:edit_any" | "time:delete_any",
): Promise<{ shift: ShiftRow; forOther: boolean }> {
  const where = { tenantId: ctx.tenantId, id: shiftId, deletedAt: null };
  const seen = await tx.shift.findFirst({ where, select: { memberId: true } });
  const forOther = seen !== null && seen.memberId !== ctx.actor.memberId;
  await requireAccess(tx, ctx.tenantId, ctx.actor, forOther ? ofAnybody : "time:track");
  if (seen === null) return fail("SHIFT_CHANGED");
  await lockMember(tx, ctx.tenantId, seen.memberId);
  const shift = await tx.shift.findFirst({ where, select: shiftSelect });
  if (shift === null || (forOther && shift.stoppedAt === null)) return fail("SHIFT_CHANGED");
  return { shift, forOther };
}

/**
 * Two shifts of one member never cover the same time: it would be counted
 * twice. Seconds may meet, as a clock keeps them and a typed time does not.
 *
 * For somebody else's shift only finished ones are looked at. "There is already
 * a shift at that time", with none to be seen, would say that they are clocked
 * in now, and since when.
 */
async function assertFree(
  tx: TenantDb,
  { tenantId, memberId, exceptId, forOther = false }: { tenantId: string; memberId: string; exceptId?: string; forOther?: boolean },
  times: ShiftTimes,
  now: Date,
) {
  const until = times.stoppedAt ?? now;
  const others = await tx.shift.findMany({
    where: {
      tenantId,
      memberId,
      deletedAt: null,
      ...(exceptId === undefined ? {} : { id: { not: exceptId } }),
      startedAt: { lt: until },
      OR: [{ stoppedAt: { gt: times.startedAt } }, ...(forOther ? [] : [{ stoppedAt: null }])],
    },
    select: { startedAt: true, stoppedAt: true },
  });
  const shared = (o: { startedAt: Date; stoppedAt: Date | null }): number =>
    secondsBetween(
      o.startedAt > times.startedAt ? o.startedAt : times.startedAt,
      o.stoppedAt !== null && o.stoppedAt < until ? o.stoppedAt : until,
    );
  if (others.some((o) => shared(o) >= 60)) fail("SHIFT_OVERLAP");
}

const breakData = (b: BreakTimes) => ({
  startedAt: b.startedAt,
  stoppedAt: b.stoppedAt,
  durationSeconds: b.stoppedAt === null ? null : secondsBetween(b.startedAt, b.stoppedAt),
});

async function createBreaks(tx: TenantDb, ctx: TimeCtx, shift: { id: string; memberId: string }, breaks: BreakTimes[]) {
  if (breaks.length === 0) return;
  await tx.shiftBreak.createMany({
    data: breaks.map((b) => ({
      id: randomUUID(),
      tenantId: ctx.tenantId,
      shiftId: shift.id,
      memberId: shift.memberId,
      createdByMemberId: ctx.actor.memberId,
      ...breakData(b),
    })),
  });
}

/**
 * time:track (own) / time:edit_any (another member's finished one) — write the
 * times that were changed.
 *
 * One the system closed is confirmed by saying when it ended, or by changing
 * nothing: it is right as it stands. A break put into it says neither, and it
 * goes on waiting for its end.
 *
 * An OPEN shift can have its start and its breaks put right; clocking out is
 * what ends it.
 */
export async function changeShift(ctx: TimeCtx, shiftId: string, change: ShiftChange): Promise<ShiftRow> {
  return withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) =>
      guarded(async () => {
        const { shift: was, forOther } = await lockedShift(tx, ctx, shiftId, "time:edit_any");
        if (was.stoppedAt === null && change.end !== undefined) fail("INVALID_INPUT", "an open shift ends by clocking out");
        const now = new Date();
        const put = changedShift(was, change, { timeZone: was.timezone, now });
        if (!put.ok) return fail(put.code);
        const next = put.times;

        const before = new Map(was.breaks.map((b) => [b.id, b]));
        const kept = new Set(next.breaks.map((b) => b.id));
        const gone = was.breaks.filter((b) => !kept.has(b.id)).map((b) => b.id);
        const moved = next.breaks.filter((b) => b.id !== null && !sameTimes(b, before.get(b.id)!));
        const added = next.breaks.filter((b) => b.id === null);
        const fields = [
          ...(same(next.startedAt, was.startedAt) ? [] : ["startedAt"]),
          ...(same(next.stoppedAt, was.stoppedAt) ? [] : ["stoppedAt"]),
          ...(gone.length + moved.length + added.length === 0 ? [] : ["breaks"]),
        ];
        const confirms = was.needsReview && (change.end !== undefined || changesNothing(change));
        // Nothing to write and nothing to confirm. On somebody else's it is
        // written down all the same: that nothing changed told them the times.
        if (fields.length === 0 && !confirms && !forOther) return was;

        const spanMoves = fields.includes("startedAt") || fields.includes("stoppedAt");
        if (spanMoves) {
          await assertFree(tx, { tenantId: ctx.tenantId, memberId: was.memberId, exceptId: was.id, forOther }, next, now);
        }
        if (fields.includes("breaks")) {
          // The database refuses a break outside its shift, and a shift that
          // leaves one outside: so the shift is first as long as the old span
          // and the new one together, then come the breaks, then the new span.
          if (spanMoves) {
            await tx.shift.update({
              where: { id: was.id },
              data: {
                startedAt: next.startedAt < was.startedAt ? next.startedAt : was.startedAt,
                ...(was.stoppedAt && next.stoppedAt && next.stoppedAt > was.stoppedAt ? { stoppedAt: next.stoppedAt } : {}),
              },
              select: { id: true },
            });
          }
          if (gone.length > 0) await tx.shiftBreak.deleteMany({ where: { tenantId: ctx.tenantId, shiftId: was.id, id: { in: gone } } });
          for (const b of moved) {
            await tx.shiftBreak.update({ where: { id: b.id! }, data: breakData(b), select: { id: true } });
          }
          await createBreaks(tx, ctx, was, added);
        }
        const shift = await tx.shift.update({
          where: { id: was.id },
          data: {
            startedAt: next.startedAt,
            stoppedAt: next.stoppedAt,
            workedSeconds: put.workedSeconds,
            localDate: localDateColumn(next.startedAt, was.timezone),
            ...(confirms ? { needsReview: false, reviewReason: null } : {}),
          },
          select: shiftSelect,
        });
        await record(tx, {
          action: forOther ? "shift.edited_by_other" : "shift.updated",
          targetType: "Shift",
          targetId: was.id,
          metadata: {
            fields,
            confirmed: confirms,
            ...(fields.length === 0 ? {} : { from: trail(was), to: trail(next) }),
            ...(forOther ? { memberId: was.memberId } : {}),
          },
        });
        return shift;
      }),
    LOCKED_TX,
  );
}

/** time:track — a shift nobody clocked, the member's own, typed in whole. */
export async function addShift(
  ctx: TimeCtx,
  input: { day: string; start: string; end: string; breaks: readonly { start: string; end: string }[] },
): Promise<ShiftRow> {
  await ensureTimeDefaults(ctx.tenantId);
  await settleMemberOnce(ctx.tenantId, ctx.actor.memberId);
  return withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) =>
      guarded(async () => {
        const memberId = ctx.actor.memberId;
        await requireAccess(tx, ctx.tenantId, ctx.actor, "time:track");
        await assertNoticeAcknowledged(tx, ctx.tenantId, memberId);
        const { timezone, prefs } = await resolveZone(tx, ctx.tenantId, memberId);
        if (!prefs.time.shiftsEnabled) fail("SHIFTS_DISABLED");
        await lockMember(tx, ctx.tenantId, memberId);
        const now = new Date();
        const put = typedShift(input, { timeZone: timezone, now });
        if (!put.ok) return fail(put.code);
        const { startedAt, stoppedAt, breaks } = put.times;
        await assertFree(tx, { tenantId: ctx.tenantId, memberId }, put.times, now);
        const id = randomUUID();
        await tx.shift.create({
          data: {
            id,
            tenantId: ctx.tenantId,
            memberId,
            startedAt,
            stoppedAt,
            workedSeconds: put.workedSeconds,
            timezone,
            localDate: localDateColumn(startedAt, timezone),
            createdByMemberId: memberId,
          },
          select: { id: true },
        });
        await createBreaks(tx, ctx, { id, memberId }, breaks);
        await record(tx, { action: "shift.created", targetType: "Shift", targetId: id, metadata: { to: trail(put.times) } });
        return (await tx.shift.findFirst({ where: { tenantId: ctx.tenantId, id }, select: shiftSelect }))!;
      }),
    LOCKED_TX,
  );
}

/**
 * time:track (own) / time:delete_any (another member's) — take away a shift
 * that never was. A finished one: whoever clocked in by mistake clocks out
 * first. The row is kept, for the workspace's own export and nothing else, and
 * the trail has its times.
 */
export async function deleteShift(ctx: TimeCtx, shiftId: string): Promise<void> {
  await withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) =>
      guarded(async () => {
        const { shift, forOther } = await lockedShift(tx, ctx, shiftId, "time:delete_any");
        if (shift.stoppedAt === null) fail("INVALID_INPUT", "an open shift ends by clocking out");
        await tx.shift.update({ where: { id: shift.id }, data: { deletedAt: new Date() }, select: { id: true } });
        await record(tx, {
          action: "shift.deleted",
          targetType: "Shift",
          targetId: shift.id,
          metadata: { from: trail(shift), ...(forOther ? { memberId: shift.memberId } : {}) },
        });
      }),
    LOCKED_TX,
  );
}

/** How many of them /time lists; the others are counted. */
export const UNCONFIRMED_SHOWN = 5;

/**
 * time:track — the member's OWN shifts that ended because nobody clocked out,
 * whatever their day, latest first. Each waits for its member to say when they
 * stopped, or that it is right.
 */
export async function listUnconfirmedShifts(ctx: TimeCtx): Promise<{ shifts: ShiftRow[]; total: number }> {
  await settleMemberOnce(ctx.tenantId, ctx.actor.memberId);
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "time:track");
    const where = {
      tenantId: ctx.tenantId,
      memberId: ctx.actor.memberId,
      deletedAt: null,
      needsReview: true,
      stoppedAt: { not: null },
    };
    const shifts = await tx.shift.findMany({ where, orderBy: { startedAt: "desc" }, take: UNCONFIRMED_SHOWN, select: shiftSelect });
    const total = shifts.length < UNCONFIRMED_SHOWN ? shifts.length : await tx.shift.count({ where });
    return { shifts, total };
  });
}

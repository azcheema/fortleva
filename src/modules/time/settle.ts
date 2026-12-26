import { cache } from "react";

import { record } from "@/audit/record";
import { withTenant, type TenantDb } from "@/db";
import { addHours, floorToSecond, secondsBetween } from "@/lib/duration";
import { errorTag } from "@/lib/error-tag";
import { readPreferences } from "@/preferences/service";

import { LOCKED_TX, lockMember } from "./ctx";
import { recomputeTouched } from "./summary";
import { workedSecondsOf } from "./worked";

/**
 * The lazy sweep (DATA_MODEL.md §6.15 "Timer policy"; PLAN.md 2T risk 2):
 * applied before every timer/shift read and write so the 12 h entry
 * auto-stop and the 14 h shift auto-stop are correct BEFORE Vercel Pro
 * crons exist. Runs under the SYSTEM principal in its own bounded
 * transaction (it must audit as SYSTEM, never as the viewer) and is
 * idempotent by construction: the stop instant is the deterministic
 * bound `started_at + cap`, so a cron and a lazy pass that race agree
 * on the row — and the writes below are GUARDED (`stopped_at IS NULL`,
 * count-checked) so two passes that read the same running row before
 * either commits still produce ONE stop, ONE audit row, ONE recompute
 * (the review found five concurrent settles per /time render writing
 * duplicate `timer.auto_stopped` rows).
 *
 * WHEN THERE IS SOMETHING TO END it takes the member's lock first and reads
 * the shift again behind it (slice 145): a break ended, or a start put right,
 * between the read and the write would otherwise stand outside the shift this
 * closes, which the database refuses.
 */

export type SettleResult = { autoStoppedEntries: number; autoStoppedShifts: number };

const NOTHING: SettleResult = { autoStoppedEntries: 0, autoStoppedShifts: 0 };

const openShiftOf = (tx: TenantDb, tenantId: string, memberId: string) =>
  tx.shift.findFirst({
    where: { tenantId, memberId, stoppedAt: null, deletedAt: null },
    select: {
      id: true,
      startedAt: true,
      breaks: { select: { id: true, startedAt: true, stoppedAt: true } },
    },
  });

export async function settleMember(
  tenantId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<SettleResult> {
  return withTenant(tenantId, { type: "system" }, async (tx) => {
    const { time: caps } = await readPreferences(tx, tenantId);
    const running = await tx.timeEntry.findFirst({
      where: { tenantId, memberId, stoppedAt: null, deletedAt: null },
      select: { id: true, startedAt: true, projectId: true, localDate: true },
    });
    const shiftCap = (startedAt: Date): Date => floorToSecond(addHours(startedAt, caps.shiftAutoStopHours));
    const entryEnd = running === null ? null : floorToSecond(addHours(running.startedAt, caps.autoStopHours));
    const entryDue = entryEnd !== null && entryEnd <= now;
    const seen = await openShiftOf(tx, tenantId, memberId);
    const shiftDue = seen !== null && shiftCap(seen.startedAt) <= now;
    if (!entryDue && !shiftDue) return NOTHING;

    await lockMember(tx, tenantId, memberId);
    const out: SettleResult = { ...NOTHING };

    if (running !== null && entryDue) {
      // Guarded: a concurrent stop (user or another pass) that landed
      // first wins; this pass then does nothing further.
      const { count } = await tx.timeEntry.updateMany({
        where: { id: running.id, stoppedAt: null },
        data: {
          stoppedAt: entryEnd,
          durationSeconds: secondsBetween(running.startedAt, entryEnd),
          needsReview: true,
          reviewReason: "AUTO_STOPPED",
        },
      });
      if (count === 1) {
        await recomputeTouched(tx, tenantId, [{ projectId: running.projectId, localDate: running.localDate }]);
        await record(tx, {
          action: "timer.auto_stopped",
          targetType: "TimeEntry",
          targetId: running.id,
          metadata: { capHours: caps.autoStopHours, memberId },
        });
        out.autoStoppedEntries = 1;
      }
    }

    const open = shiftDue ? await openShiftOf(tx, tenantId, memberId) : null;
    if (open !== null && shiftCap(open.startedAt) <= now) {
      // Never before a break that has ended: with the workspace's hours made
      // fewer, or the start put earlier by hand, one can lie past the cap, and
      // the database keeps every break inside its shift.
      const bound = open.breaks.reduce(
        (end, b) => (b.stoppedAt !== null && b.stoppedAt > end ? b.stoppedAt : end),
        shiftCap(open.startedAt),
      );
      const openBreak = open.breaks.find((b) => b.stoppedAt === null);
      let breaks = open.breaks;
      if (openBreak) {
        if (openBreak.startedAt >= bound) {
          // Began after the shift is deemed over: it cannot lie inside the
          // closed span — removed, recorded in the audit metadata.
          await tx.shiftBreak.deleteMany({ where: { id: openBreak.id, stoppedAt: null } });
          breaks = breaks.filter((b) => b.id !== openBreak.id);
        } else {
          await tx.shiftBreak.updateMany({
            where: { id: openBreak.id, stoppedAt: null },
            data: { stoppedAt: bound, durationSeconds: secondsBetween(openBreak.startedAt, bound) },
          });
          breaks = breaks.map((b) => (b.id === openBreak.id ? { ...b, stoppedAt: bound } : b));
        }
      }
      const { count } = await tx.shift.updateMany({
        where: { id: open.id, stoppedAt: null },
        data: {
          stoppedAt: bound,
          workedSeconds: workedSecondsOf({ startedAt: open.startedAt, stoppedAt: bound }, breaks),
          needsReview: true,
          reviewReason: "AUTO_STOPPED",
        },
      });
      if (count === 1) {
        await record(tx, {
          action: "shift.auto_stopped",
          targetType: "Shift",
          targetId: open.id,
          metadata: {
            capHours: caps.shiftAutoStopHours,
            memberId,
            ...(openBreak ? { openBreak: openBreak.id, breakDropped: openBreak.startedAt >= bound } : {}),
          },
        });
        out.autoStoppedShifts = 1;
      }
    }
    return out;
  }, LOCKED_TX);
}

/**
 * Once per request: the page, the layout's pill snapshot and every
 * service read of one render used to each open their own SYSTEM settle
 * transaction for the same member (five on /time). React's `cache()`
 * dedupes by (tenantId, memberId) inside one server request and is a
 * plain pass-through outside one (jobs, tests), so the semantics above
 * are unchanged — only the redundant transactions are gone.
 *
 * IT NEVER THROWS (slice 145). It runs before the timer in the bar of every
 * page is read, so a shift it could not end would have shut its member out of
 * the whole app until somebody mended the row. The page is drawn over the row
 * as it stands instead, the next one tries again, and the hourly run's pass
 * says how many it could not end.
 */
export const settleMemberOnce = cache(async (tenantId: string, memberId: string): Promise<SettleResult> => {
  try {
    return await settleMember(tenantId, memberId);
  } catch (e) {
    console.error(`[time] a member's running time could not be settled (${memberId}): ${errorTag(e)}`);
    return NOTHING;
  }
});

/**
 * Tenant-wide pass for the cron / POST /api/jobs/run: only the members
 * with something actually PAST its bound (the discovery query applies the
 * caps), so a tick over a tenant where everyone is simply working opens
 * no per-member transaction at all. Bounded and idempotent like the
 * per-member pass. One member's failure is counted and stops nobody else's.
 */
export async function settleTenant(tenantId: string, now: Date = new Date()): Promise<SettleResult & { failed: number }> {
  const memberIds = await withTenant(tenantId, { type: "system" }, async (tx) => {
    const { time: caps } = await readPreferences(tx, tenantId);
    const past = (hours: number) => ({ tenantId, stoppedAt: null, deletedAt: null, startedAt: { lte: addHours(now, -hours) } });
    const entries = await tx.timeEntry.findMany({ where: past(caps.autoStopHours), select: { memberId: true }, distinct: ["memberId"] });
    const shifts = await tx.shift.findMany({ where: past(caps.shiftAutoStopHours), select: { memberId: true }, distinct: ["memberId"] });
    return [...new Set([...entries, ...shifts].map((r) => r.memberId))];
  });
  const out = { ...NOTHING, failed: 0 };
  for (const memberId of memberIds) {
    try {
      const r = await settleMember(tenantId, memberId, now);
      out.autoStoppedEntries += r.autoStoppedEntries;
      out.autoStoppedShifts += r.autoStoppedShifts;
    } catch (e) {
      out.failed += 1;
      console.error(`[time] a member's running time could not be settled (${memberId}): ${errorTag(e)}`);
    }
  }
  return out;
}

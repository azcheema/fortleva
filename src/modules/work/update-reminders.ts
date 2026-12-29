import { record } from "@/audit/record";
import { withTenant, type TenantDb } from "@/db";
import { moduleOpenUnderSystem } from "@/entitlements/resolver";
import { dateColumn, isoDateOf, localDateString, localHourInstant, startOfLocalDay } from "@/lib/duration";
import { addDays } from "@/lib/week";
import { DIGEST_SENDING_TENANT_STATUSES } from "@/notify/digest";
import { emit } from "@/notify/emit";
import { whoHears } from "@/notify/who-hears";
import { readPreferences } from "@/preferences/service";

import {
  UPDATE_REMINDER_HOUR,
  UPDATE_REMINDER_LAST_HOUR,
  isUpdateWeekday,
  nextRoundDayOf,
  reminderSlotOn,
  reminderStepOn,
  scheduleInputOf,
  updateScheduleAt,
  type ScheduledProject,
  type UpdateScheduleStatus,
} from "./update-schedule";

/**
 * PROGRESS-UPDATE REMINDERS (Phase 5 slice 102; founder decision C70; PLAN
 * Phase 5 "`ProjectUpdateSchedule` … +1/+2 working-day reminders"). Run per
 * tenant by `src/jobs/update-reminders.ts`, which found the tenant under the
 * audited platform seam; everything here runs under THIS tenant's SYSTEM
 * principal, RLS live.
 *
 * WHAT IS SENT. For each ACTIVE project with a cadence whose update is due
 * today or late (`update-schedule.ts` decides, in the workspace's zone):
 * `project_update.due` — on the round's day (step 0) and on the next two
 * working days (1, 2), each between 09:00 and 17:00 workspace time, never on
 * a weekend; and, while it stays missing, a new round on every later
 * scheduled day (C70 (e)). A run outside those hours, or that missed a day,
 * sends nothing for it: each reminder belongs to one day.
 *
 * WHO HEARS (C70 (a), (f), C117): the project's LEAD, if they can publish —
 * ACTIVE, holding every one of `RECEIVER_CODES`, and reaching the project;
 * otherwise everyone ASSIGNED to the project who can; otherwise the client's
 * people who can, and at the last the owners (`whoHears`), so a cadence nobody
 * was put on still reminds somebody. Whoever MAKES a project leads it (C117),
 * so on a project where nobody has changed that it is its maker, alone. Only a
 * publish clears the reminder, so a reminder never goes to someone who could
 * not finish the job; `:view` because the mail's link is the Updates tab (C34:
 * never a page that would refuse them). While the workspace's work module is
 * closed, nobody is reminded of anything.
 *
 * ONE TRANSACTION PER REMINDER: the project re-read and its whole state
 * recomputed — status, cadence, day, `since`, the portal switch, the newest
 * counting post — and the round and step compared with the plan's; then the
 * dedupe row (`project_update_reminder_sent`, ON CONFLICT DO NOTHING — a
 * conflict is "already sent", which also settles two runs racing), the
 * inbox rows and mails (`notify.emit`) and `project_update.reminder_sent`,
 * committed together or not at all. A post published since the plan, a
 * changed day, a paused project — each sends nothing; and who hears is asked
 * there too, of the people as they stand at that moment.
 *
 * A WORKSPACE THAT IS NOT SENDING — suspended, being offboarded, closed —
 * is reminded of nothing (one suspended in the seconds between a plan and
 * its send can still get that run's inbox rows — accepted, the fix-pass
 * review's low) (the code and security reviews' medium: with C70
 * (e) a reminder repeats every due day, so a closed workspace would be
 * mailed for ever). The job's discovery leaves such tenants out; `plan`
 * checks again in the tenant's own transaction — the digests' rule.
 *
 * Reads in SEQUENCE on each transaction (AGENTS.md's `Promise.all` trap).
 * Nothing here names a project in a mail: `params` carries the project's
 * key (for the link), the step and whether it is late — never a name
 * (`notify.emit`'s rule).
 */

const SYSTEM = { type: "system" } as const;

/**
 * What a receiver must hold: the project, its Updates tab, and the verb that
 * clears the reminder. The same for a scheduled post somebody else has to send
 * (`scheduled-updates.ts`).
 */
export const RECEIVER_CODES = ["project:view", "project_update:view", "project_update:publish"] as const;

/** Dedupe rows are swept this long after their day — long past any step that could still need them. */
export const UPDATE_REMINDER_SWEEP_DAYS = 60;

const projectSelect = {
  id: true,
  key: true,
  clientId: true,
  status: true,
  archivedAt: true,
  portalEnabled: true,
  leadMemberId: true,
  updateCadence: true,
  updateWeekday: true,
  updateScheduleSince: true,
} as const;

type ProjectRow = ScheduledProject & {
  readonly id: string;
  readonly key: string;
  readonly clientId: string;
  readonly portalEnabled: boolean;
  readonly leadMemberId: string | null;
};

/**
 * The newest post that counts for a project's schedule: PUBLISHED (never an
 * archived or retracted one — it was taken back), and while the client
 * portal is ON, one the client can see (C70 (g)).
 */
export async function lastCountingPostAt(
  tx: TenantDb,
  tenantId: string,
  projectId: string,
  portalEnabled: boolean,
): Promise<Date | null> {
  const row = await tx.projectUpdate.findFirst({
    where: { tenantId, projectId, status: "PUBLISHED", ...(portalEnabled ? { visibility: "CLIENT_VISIBLE" } : {}) },
    select: { publishedAt: true },
    orderBy: [{ publishedAt: "desc" }, { seq: "desc" }],
  });
  return row?.publishedAt ?? null;
}

/** Whether a post scheduled with this audience would count for the project's schedule once out (C70 (g)). */
const countsOnceOut = (portalEnabled: boolean, visibility: string | null): boolean =>
  !portalEnabled || visibility === "CLIENT_VISIBLE";

/**
 * The instant a round ends — the start of the NEXT round's day, in the
 * workspace's zone (slice 135; both reviews' medium, the re-checks' M1 and
 * L1): a post scheduled to go out BEFORE it is in hand for the round; one
 * scheduled for a later round — weeks out, say — silences nothing, and the
 * round is reminded and badged as usual. `slot` is the round's own day
 * (`reminderSlotOn`), never the first missed due day.
 */
function roundEndOf(
  project: { readonly updateCadence: string; readonly updateWeekday: number },
  slot: string,
  timeZone: string,
): Date {
  const next =
    (project.updateCadence === "WEEKLY" || project.updateCadence === "BIWEEKLY" || project.updateCadence === "MONTHLY") &&
    isUpdateWeekday(project.updateWeekday)
      ? nextRoundDayOf(project.updateCadence, project.updateWeekday, slot)
      : addDays(slot, 7);
  return startOfLocalDay(next, timeZone);
}

/** A scheduled post that would count, going out before `before` (slice 135). */
async function hasCountingSchedule(
  tx: TenantDb,
  tenantId: string,
  projectId: string,
  portalEnabled: boolean,
  before: Date,
): Promise<boolean> {
  const row = await tx.projectUpdate.findFirst({
    where: {
      tenantId,
      projectId,
      status: "DRAFT",
      scheduledFor: { lt: before },
      ...(portalEnabled ? { scheduledVisibility: "CLIENT_VISIBLE" } : {}),
    },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Where these projects' schedules stand at `now`, by the rule the job sends
 * by: ONE read for a project's header badge and its Updates tab, its client's
 * first page and the project health table, so that no two of them say
 * different things of one project (slice 158: the table called an update late
 * that was written and waiting for its hour). A project is missing here when
 * there is nothing to say of it: no cadence, not ACTIVE, or the next post is
 * in hand.
 *
 * The caller has already read the projects in scope, and asked whether the
 * reader may know (`project_update:view`); `now` is a parameter so a test can
 * stand on a due or late day.
 */
export async function readUpdateSchedules(
  tx: TenantDb,
  tenantId: string,
  projects: readonly (ScheduledProject & { readonly id: string; readonly portalEnabled: boolean })[],
  now: Date = new Date(),
): Promise<ReadonlyMap<string, UpdateScheduleStatus>> {
  const standing = new Map<string, UpdateScheduleStatus>();
  const scheduled = projects.filter((p) => p.updateCadence !== "NONE" && p.status === "ACTIVE" && p.archivedAt === null);
  if (scheduled.length === 0) return standing;
  const { timezone } = await readPreferences(tx, tenantId);
  // Which post counts depends on the project's own portal switch (C70 (g), `lastCountingPostAt`).
  const own = { projectId: { in: scheduled.filter((p) => !p.portalEnabled).map((p) => p.id) } };
  const shared = { projectId: { in: scheduled.filter((p) => p.portalEnabled).map((p) => p.id) } };
  const published = await tx.projectUpdate.groupBy({
    by: ["projectId"],
    where: { tenantId, status: "PUBLISHED", OR: [own, { ...shared, visibility: "CLIENT_VISIBLE" }] },
    _max: { publishedAt: true },
  });
  const planned = await tx.projectUpdate.groupBy({
    by: ["projectId"],
    where: { tenantId, status: "DRAFT", scheduledFor: { not: null }, OR: [own, { ...shared, scheduledVisibility: "CLIENT_VISIBLE" }] },
    _min: { scheduledFor: true },
  });
  const lastOf = new Map(published.map((r) => [r.projectId, r._max.publishedAt]));
  const goesOut = new Map(planned.map((r) => [r.projectId, r._min.scheduledFor]));
  const today = localDateString(now, timezone);
  for (const p of scheduled) {
    const status = updateScheduleAt(scheduleInputOf(p, lastOf.get(p.id) ?? null, timezone), now);
    if (status === null) continue;
    // A post scheduled to go out within the CURRENT round (slice 135) is in
    // hand: no "due" or "late" badge, as the job sends no reminder (`plan`) —
    // and, before the due day, no "next update due" line either: the next
    // update is written, and its page and the list say when it goes out.
    // The round is today's reminder slot — not `dueOn`, which stays on the
    // FIRST missed day for as long as nothing is posted (the re-check's M1).
    const slot =
      p.updateCadence !== "NONE" && isUpdateWeekday(p.updateWeekday)
        ? (reminderSlotOn(p.updateCadence, p.updateWeekday, status.dueOn, today) ?? status.dueOn)
        : status.dueOn;
    const next = goesOut.get(p.id) ?? null;
    if (next === null || next >= roundEndOf(p, slot, timezone)) standing.set(p.id, status);
  }
  return standing;
}

/** …and where one project's stands: null when there is nothing to say of it. */
export async function readUpdateSchedule(
  tx: TenantDb,
  tenantId: string,
  project: ScheduledProject & { readonly id: string; readonly portalEnabled: boolean },
  now: Date = new Date(),
): Promise<UpdateScheduleStatus | null> {
  return (await readUpdateSchedules(tx, tenantId, [project], now)).get(project.id) ?? null;
}

/** The reminder a project is owed at `now`, or null — the plan's and the send's one answer. */
function owedAt(
  project: ProjectRow,
  last: Date | null,
  timeZone: string,
  now: Date,
): { readonly dueOn: string; readonly slot: string; readonly step: number } | null {
  const status = updateScheduleAt(scheduleInputOf(project, last, timeZone), now);
  if (status === null || status.state === "scheduled") return null;
  if (project.updateCadence === "NONE" || !isUpdateWeekday(project.updateWeekday)) return null;
  const today = localDateString(now, timeZone);
  const slot = reminderSlotOn(project.updateCadence, project.updateWeekday, status.dueOn, today);
  if (slot === null) return null;
  const step = reminderStepOn(slot, today);
  return step === null ? null : { dueOn: status.dueOn, slot, step };
}

type Owed = {
  readonly project: ProjectRow;
  readonly dueOn: string;
  readonly slot: string;
  readonly step: number;
};

type Plan = { readonly timeZone: string; readonly owed: readonly Owed[] };

async function plan(tx: TenantDb, tenantId: string, now: Date): Promise<Plan> {
  const prefs = await readPreferences(tx, tenantId);
  const timeZone = prefs.timezone;
  const today = localDateString(now, timeZone);
  await tx.projectUpdateReminderSent.deleteMany({
    where: { tenantId, dueOn: { lt: dateColumn(addDays(today, -UPDATE_REMINDER_SWEEP_DAYS)) } },
  });
  const empty: Plan = { timeZone, owed: [] };
  const tenant = await tx.tenant.findFirst({ where: { id: tenantId }, select: { status: true } });
  if (!tenant || !(DIGEST_SENDING_TENANT_STATUSES as readonly string[]).includes(tenant.status)) return empty;
  if (!(await moduleOpenUnderSystem(tx, tenantId, "work"))) return empty;
  // The day's sending hours, in the workspace's zone: a 23:00 "due today"
  // helps nobody, and the next run on the next working day has its own step.
  if (now < localHourInstant(today, UPDATE_REMINDER_HOUR, timeZone)) return empty;
  if (now >= localHourInstant(today, UPDATE_REMINDER_LAST_HOUR, timeZone)) return empty;

  const projects: ProjectRow[] = await tx.project.findMany({
    where: { tenantId, status: "ACTIVE", archivedAt: null, updateCadence: { not: "NONE" } },
    select: projectSelect,
    orderBy: { id: "asc" },
  });
  if (projects.length === 0) return empty;
  const ids = projects.map((p) => p.id);
  // The newest post per project, twice: any published one, and the newest the
  // client can see — which one counts depends on the project's portal (C70 (g)).
  const anyPost = await tx.projectUpdate.groupBy({
    by: ["projectId"],
    where: { tenantId, projectId: { in: ids }, status: "PUBLISHED" },
    _max: { publishedAt: true },
  });
  const sharedPost = await tx.projectUpdate.groupBy({
    by: ["projectId"],
    where: { tenantId, projectId: { in: ids }, status: "PUBLISHED", visibility: "CLIENT_VISIBLE" },
    _max: { publishedAt: true },
  });
  const lastAny = new Map(anyPost.map((r) => [r.projectId, r._max.publishedAt]));
  const lastShared = new Map(sharedPost.map((r) => [r.projectId, r._max.publishedAt]));
  // A post already SCHEDULED to go out within the round (slice 135, C112) is
  // written: its project is not reminded — when it would count once out
  // (C70 (g): a client-visible one while the portal is on). If the job
  // refuses it, somebody who can send it is told (`scheduled-updates.ts`).
  const scheduled = await tx.projectUpdate.findMany({
    where: { tenantId, projectId: { in: ids }, status: "DRAFT", scheduledFor: { not: null } },
    select: { projectId: true, scheduledVisibility: true, scheduledFor: true },
  });
  const sent = new Set(
    (
      await tx.projectUpdateReminderSent.findMany({
        where: { tenantId, projectId: { in: ids }, dueOn: { gte: dateColumn(addDays(today, -7)) } },
        select: { projectId: true, dueOn: true, step: true },
      })
    ).map((r) => `${r.projectId}|${isoDateOf(r.dueOn)}|${r.step}`),
  );

  const owed: Owed[] = [];
  for (const p of projects) {
    const last = (p.portalEnabled ? lastShared.get(p.id) : lastAny.get(p.id)) ?? null;
    const o = owedAt(p, last, timeZone, now);
    if (!o || sent.has(`${p.id}|${o.slot}|${o.step}`)) continue;
    // The round is the reminder's SLOT (this round's day), never `dueOn`,
    // the first missed day (the re-check's M1).
    const roundEnd = roundEndOf(p, o.slot, timeZone);
    const inHand = scheduled.some(
      (s) =>
        s.projectId === p.id &&
        s.scheduledFor !== null &&
        s.scheduledFor < roundEnd &&
        countsOnceOut(p.portalEnabled, s.scheduledVisibility),
    );
    if (!inHand) owed.push({ project: p, ...o });
  }
  return { timeZone, owed };
}

/** Send one reminder; true when it went out. */
async function send(tenantId: string, o: Owed, timeZone: string, now: Date): Promise<boolean> {
  return withTenant(tenantId, SYSTEM, async (tx) => {
    // The project as it stands NOW, its whole state recomputed: still owed
    // THIS round's THIS step.
    const project: ProjectRow | null = await tx.project.findFirst({
      where: { tenantId, id: o.project.id },
      select: projectSelect,
    });
    if (!project) return false;
    const last = await lastCountingPostAt(tx, tenantId, project.id, project.portalEnabled);
    const still = owedAt(project, last, timeZone, now);
    if (!still || still.slot !== o.slot || still.step !== o.step || still.dueOn !== o.dueOn) return false;
    if (await hasCountingSchedule(tx, tenantId, project.id, project.portalEnabled, roundEndOf(project, still.slot, timeZone))) {
      return false;
    }
    const receivers = await whoHears(
      tx,
      tenantId,
      { clientId: project.clientId, projectId: project.id },
      RECEIVER_CODES,
      [["PROJECT_LEAD", [project.leadMemberId]]],
    );
    if (receivers.size === 0) return false;

    const { count } = await tx.projectUpdateReminderSent.createMany({
      data: [{ tenantId, projectId: project.id, dueOn: dateColumn(o.slot), step: o.step }],
      skipDuplicates: true,
    });
    if (count === 0) return false; // already sent — a concurrent run got there first
    await emit(tx, tenantId, {
      kind: "project_update.due",
      entity: { type: "Project", id: project.id },
      clientId: project.clientId,
      projectId: project.id,
      receivers,
      // The key for the link; the step and whether the update is late, for
      // the mail's wording (a later round's first reminder is late too — the
      // code review's low) — no name.
      params: { projectKey: project.key, step: String(o.step), late: o.slot !== o.dueOn || o.step > 0 ? "1" : "0" },
      dedupeKey: `project_update.due:${project.id}:${o.slot}:${o.step}`,
    });
    await record(tx, {
      action: "project_update.reminder_sent",
      targetType: "Project",
      targetId: project.id,
      metadata: { dueOn: o.dueOn, round: o.slot, step: o.step, receivers: receivers.size },
    });
    return true;
  });
}

/** Reminders sent (one per project per step, however many receivers). */
export type UpdateReminderRun = { readonly sent: number };

/**
 * The per-tenant body of the job. Idempotent: run it as often as you like —
 * each reminder goes once (its dedupe row) and only on its own day.
 *
 * `beforeSend` is a TEST SEAM and nothing else: the dbtest changes the world
 * between the plan and a send (a post published, a receiver suspended, the
 * day changed) to prove the send's re-check. The job never passes it.
 */
export async function sendUpdateReminders(
  tenantId: string,
  now: Date = new Date(),
  opts: { readonly beforeSend?: (projectId: string) => Promise<void> } = {},
): Promise<UpdateReminderRun> {
  const p = await withTenant(tenantId, SYSTEM, (tx) => plan(tx, tenantId, now));
  let sent = 0;
  for (const o of p.owed) {
    if (opts.beforeSend) await opts.beforeSend(o.project.id);
    if (await send(tenantId, o, p.timeZone, now)) sent += 1;
  }
  return { sent };
}

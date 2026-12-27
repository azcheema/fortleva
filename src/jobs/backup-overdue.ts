import { withPlatform } from "@/db";

import type { JobFailure } from "./run-jobs";

/**
 * A BACKUP THAT IS OVERDUE (C118; RUNBOOK §4). A backup is made by hand, once a
 * month, on a disk that is in no computer: nothing here can make one, and the
 * month in which nobody thinks of it is the one before it is needed. So the
 * hourly run looks for when the last was made, which `./make-backup` writes down
 * (`platform.backup_made`), and says so when it is long ago.
 *
 * ON MONDAYS ONLY. The hourly run mails whoever runs Fortleva about what it found
 * once a day for as long as it finds it (`./job-alarm`), and a daily mail about
 * the same disk would be one more to delete unread.
 */
const DAY_MS = 24 * 60 * 60_000;
/** A month, and a week for the summer. */
export const BACKUP_EVERY_DAYS = 38;
/** From the first workspace to the first backup. */
export const FIRST_BACKUP_DAYS = 7;

export type BackupLook = {
  /** Whole days since the last backup; null when there never was one. */
  readonly days: number | null;
  readonly overdue: boolean;
};

export function lookAtBackups(last: Date | null, firstWorkspace: Date | null, now: Date): BackupLook {
  const daysSince = (at: Date): number => Math.floor((now.getTime() - at.getTime()) / DAY_MS);
  const days = last === null ? null : daysSince(last);
  const long = days === null ? firstWorkspace !== null && daysSince(firstWorkspace) >= FIRST_BACKUP_DAYS : days >= BACKUP_EVERY_DAYS;
  return { days, overdue: long && now.getUTCDay() === 1 };
}

export async function runBackupOverdue(now: Date = new Date()): Promise<BackupLook> {
  return withPlatform({ type: "system", job: "backup-overdue" }, "when was the last backup made?", async (tx) => {
    const last = await tx.auditEvent.findFirst({
      where: { tenantId: null, action: "platform.backup_made" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const first = await tx.tenant.findFirst({ orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    return lookAtBackups(last?.createdAt ?? null, first?.createdAt ?? null, now);
  });
}

export const backupNotice = (look: BackupLook): JobFailure | null =>
  look.overdue
    ? {
        job: "backupOverdue",
        why: `${look.days === null ? "there is no backup of Fortleva on a disk of your own yet" : `the last backup on your own disk is ${look.days} days old`} (RUNBOOK, chapter 4)`,
      }
    : null;

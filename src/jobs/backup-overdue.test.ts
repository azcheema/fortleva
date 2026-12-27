import { describe, expect, it, vi } from "vitest";

import { BACKUP_EVERY_DAYS, FIRST_BACKUP_DAYS, backupNotice, lookAtBackups } from "./backup-overdue";

// Its other half asks the database, which nothing here may reach.
vi.mock("@/db", () => ({ withPlatform: vi.fn() }));

/** THE REMINDER OF A BACKUP (C118): on Mondays, once the last is old or the first has not come. */
const monday = new Date("2027-03-01T00:07:00Z");
const before = (days: number) => new Date(monday.getTime() - days * 86_400_000);

describe("a backup that is overdue", () => {
  it("is one older than a month and a week, said on a Monday", () => {
    expect(monday.getUTCDay()).toBe(1);
    expect(lookAtBackups(before(BACKUP_EVERY_DAYS - 1), before(400), monday)).toEqual({ days: 37, overdue: false });
    expect(lookAtBackups(before(BACKUP_EVERY_DAYS), before(400), monday)).toEqual({ days: 38, overdue: true });
    for (let day = 1; day < 7; day += 1) {
      const other = new Date(monday.getTime() + day * 86_400_000);
      expect(lookAtBackups(before(100), before(400), other).overdue, other.toISOString()).toBe(false);
    }
  });

  it("is also one that was never made, a week after the first workspace", () => {
    expect(lookAtBackups(null, before(FIRST_BACKUP_DAYS - 1), monday)).toEqual({ days: null, overdue: false });
    expect(lookAtBackups(null, before(FIRST_BACKUP_DAYS), monday)).toEqual({ days: null, overdue: true });
    // No workspace: nothing to lose.
    expect(lookAtBackups(null, null, monday)).toEqual({ days: null, overdue: false });
  });

  it("is said in words, or not at all", () => {
    expect(backupNotice({ days: 5, overdue: false })).toBeNull();
    expect(backupNotice({ days: 41, overdue: true })?.why).toBe("the last backup on your own disk is 41 days old (RUNBOOK, chapter 4)");
    expect(backupNotice({ days: null, overdue: true })?.why).toMatch(/^there is no backup/);
  });
});

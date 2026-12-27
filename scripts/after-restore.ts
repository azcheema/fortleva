// after-restore — ONCE, AFTER A DATABASE WAS BROUGHT BACK (C118; RUNBOOK §4), by
// scripts/restore-backup.ts or by the hosting's own way back, and before anybody
// is let in: it ends what was true then and must not be true again.
//
//   pnpm exec tsx scripts/after-restore.ts [--dry-run] [--yes]
//   pnpm exec tsx scripts/after-restore.ts --help
//
// It says what it found and asks for a "yes" first. What it does is
// `afterRestore` (`src/jobs/after-restore.ts`), in one audited transaction.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/after-restore.dbtest.ts`.
import { afterAfterRestore, beforeAfterRestore, parseAfterRestoreArgs, refuseOtherVersion } from "../src/jobs/after-restore-policy";
import { announceTarget, goAhead, runOperatorScript, withDatabase } from "./operator-terminal";

const SCRIPT = "after-restore";

const HELP = `after-restore — end what a database that was brought back must not begin again with

  --dry-run             say what it would end; change nothing. Was it run before,
                        it shows the list of what only you can put right again
  --yes                 do not ask before doing it
  --help

Run it with DATABASE_URL and PLATFORM_DATABASE_URL of the database that was
brought back set in this window, once. Everybody is signed out, clients' people
are paused, links and invitations that were waiting stop working, and mail that
had not gone out is held back. Then it lists what only you can put right. On a
database that was NOT brought back it would do the same: read what it says first.
`;

async function main(): Promise<number> {
  const parsed = parseAfterRestoreArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  if (!announceTarget(SCRIPT, parsed.dryRun ? "   (dry run)" : "")) return 1;

  const { afterRestore, compareChanges } = await import("../src/jobs/after-restore");
  return withDatabase(async () => {
    const otherVersion = refuseOtherVersion(await compareChanges());
    if (otherVersion !== null) {
      console.error(`${SCRIPT}: ${otherVersion}`);
      return 1;
    }
    const found = await afterRestore({ scope: "everybody", dryRun: true });
    for (const line of beforeAfterRestore(found)) console.log(line);
    if (parsed.dryRun) {
      console.log("DRY RUN — nothing was changed.");
      // For whoever has closed the window with the list in it.
      if (found.runs.length > 0) for (const line of ["", ...afterAfterRestore(found, false)]) console.log(line);
      return 0;
    }
    if (!(await goAhead(SCRIPT, parsed.yes))) return 1;
    for (const line of afterAfterRestore(await afterRestore({ scope: "everybody", dryRun: false }))) console.log(line);
    return 0;
  });
}

runOperatorScript(SCRIPT, main);

// restore-backup — TRIES A BACKUP, OR BRINGS ONE BACK (C118; RUNBOOK §4), for the
// day the database, the storage or an account with either of them is gone. A
// mistake of an hour ago is the hosting's own to take back, and loses nothing.
//
//   pnpm exec tsx scripts/restore-backup.ts --from <folder> --check
//   pnpm exec tsx scripts/restore-backup.ts --from <folder> [--backup "<date>"] [--only database|files]
//   pnpm exec tsx scripts/restore-backup.ts --help
//
// It fills a NEW, EMPTY database, all at once or not at all, and refuses any
// other. What it does is in `src/jobs/restore-backup.ts`.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/backup.dbtest.ts`.
import {
  AFTER_BRINGING_BACK,
  AFTER_FILES_ALONE,
  backupInWords,
  filesNotBack,
  NO_PROGRAMS,
  parseRestoreBackupArgs,
  refuseStorage,
  someOf,
} from "../src/jobs/backup-policy";
import { ownerTarget } from "../src/jobs/operator-cli";
import { announceTarget, goAhead, promptHidden, runOperatorScript } from "./operator-terminal";

const SCRIPT = "restore-backup";

const HELP = `restore-backup — try a backup, or bring one back into a new, empty database

  --from     <folder>   required: the folder the backups lie in, like E:\\Fortleva
  --backup   "<date>"   which one, as its folder is named; the newest one otherwise
  --check               only try it: open and read all of it, and change nothing
  --only     <part>     bring back only the "database", or only the "files"
  --postgres <folder>   where pg_dump and pg_restore are, when they are not found
  --yes                 do not ask before going on
  --help

It asks for the backup key, hidden. To bring one back, set in this window
DIRECT_URL, the NEW database's owner address, and the four R2_ settings of the
NEW storage. Nothing is ever put over a database that is in use.
`;

async function main(): Promise<number> {
  const parsed = parseRestoreBackupArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  const refused = (why: string): number => {
    console.error(`${SCRIPT}: ${why}`);
    return 1;
  };
  const [database, files] = parsed.check ? [false, false] : [parsed.only !== "files", parsed.only !== "database"];
  if (database && !announceTarget(SCRIPT, "", ownerTarget(process.env))) return 1;
  if (files) {
    const noStorage = refuseStorage(process.env);
    if (noStorage !== null) return refused(noStorage);
    console.error(`storage: ${process.env["R2_BUCKET"]}`);
  }
  if (!process.stdin.isTTY) return refused("this has to be a terminal: it asks for the backup key.");

  const { findPrograms, PROGRAMS_NEEDED } = await import("../src/jobs/backup-postgres");
  const { addressOf } = await import("../src/jobs/database-address");
  const { openBackup, restoreDatabase, restoreFiles, tryBackup } = await import("../src/jobs/restore-backup");

  const programs = findPrograms(parsed.postgres);
  if (programs === null || programs.version < PROGRAMS_NEEDED) return refused(NO_PROGRAMS);
  const typedKey = await promptHidden("Backup key (hidden): ");
  if (typedKey === null) return refused("stopped — nothing was done.");
  const backup = await openBackup(parsed.from, typedKey, parsed.backup);
  if (typeof backup === "string") return refused(backup);
  console.log(`backup of ${backup.name}: ${backupInWords(backup.manifest)}`);
  console.log(`  made by version ${backup.manifest.commit?.slice(0, 12) ?? "(not known)"} of Fortleva, and sealed with your key`);
  for (const line of someOf(backup.manifest.missing)) console.log(`  was not in the storage when it was made: ${line}`);

  if (parsed.check) {
    console.log("opening and reading all of it…");
    const wrong = await tryBackup(backup, programs);
    for (const line of someOf(wrong)) console.error(`  WRONG: ${line}`);
    if (wrong.length > 0) return refused("this backup is damaged. Try an older one with --backup, and make a new one now.");
    console.log("All of it opens, and is what was copied.");
    return 0;
  }

  // Settings it cannot use are found out before anything is brought back.
  const storage = files ? (await import("../src/storage")).getStorage() : null;
  if (!(await goAhead(SCRIPT, parsed.yes))) return 1;
  if (database) {
    const outcome = await restoreDatabase(backup, programs, addressOf(process.env["DIRECT_URL"])!, (line) => console.log(line));
    if ("refusal" in outcome) return refused(outcome.refusal);
    for (const line of someOf(outcome.differences)) console.error(`  DIFFERENT: ${line}`);
    if (outcome.differences.length > 0) {
      return refused("the database did not come back as it was. Do not use it: make a new, empty one, in a project of its own, and try again.");
    }
    console.log("The database is back, and nothing is missing.");
  }
  let notBack: string | null = null;
  if (storage !== null) {
    console.log("bringing the files back…");
    const outcome = await restoreFiles(backup, storage);
    for (const line of someOf(outcome.unread)) console.error(`  NOT READABLE on this disk: ${line}`);
    for (const line of someOf(outcome.refused)) console.error(`  NOT TAKEN by the storage: ${line}`);
    console.log(`Files: ${outcome.brought} brought back, ${outcome.there} there already, ${outcome.unread.length + outcome.refused.length} not back.`);
    notBack = filesNotBack(outcome);
  }
  // Said whatever became of the files: the next run brings only those, and would not say it.
  for (const line of database ? AFTER_BRINGING_BACK : AFTER_FILES_ALONE) console.log(line);
  return notBack === null ? 0 : refused(notBack);
}

runOperatorScript(
  SCRIPT,
  main,
  "Was it only trying a backup? Then nothing has changed. Otherwise the database comes back whole or not at all, and a file that is\n" +
    "back stays. Run it again; if it then says that the database is not empty, make a new one and begin there: nobody has looked\n" +
    "whether everything is in this one.",
);

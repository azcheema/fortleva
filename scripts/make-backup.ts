// make-backup — EVERYTHING FORTLEVA HOLDS, ON A DISK OF YOUR OWN (C118; RUNBOOK §4).
// The hosting keeps the database for some days and the storage keeps no copy of
// the files at all; neither helps when an account there is gone, or when what was
// deleted is missed a month later.
//
//   pnpm exec tsx scripts/make-backup.ts --to <folder>
//   pnpm exec tsx scripts/make-backup.ts --help
//
// It reads Fortleva and changes nothing in it, and only adds to the folder. All of
// it is locked, for a key that is shown once, on the first day of the folder, and
// asked for every time: to see that the folder is still locked for it, to seal
// what was made, and to try it. What it does is `makeBackup`
// (`src/jobs/make-backup.ts`).
//
// Leaves with 0 when all of it was copied, 2 when the storage lacked a file the
// database names, 1 for anything else.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/backup.dbtest.ts`.
import {
  backupInWords,
  missingInWords,
  NEW_FOLDER,
  NEW_KEY,
  NO_PROGRAMS,
  parseMakeBackupArgs,
  refuseStorage,
  someOf,
  TRYING,
} from "../src/jobs/backup-policy";
import { announceTarget, promptHidden, runOperatorScript, withDatabase } from "./operator-terminal";

const SCRIPT = "make-backup";

const HELP = `make-backup — copy the database and every stored file to a disk of your own, locked

  --to       <folder>   required: a folder on that disk, like E:\\Fortleva
  --postgres <folder>   where pg_dump and pg_restore are, when they are not found
  --help

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window, and the four R2_ settings of its storage (RUNBOOK §4 has all of them in
one block). It changes nothing in Fortleva. The first backup in a folder makes a
key, which you save in the password manager; the next ones ask for it. A file that
is there already is not fetched again, and at the end all of it is opened and read.
`;

async function main(): Promise<number> {
  const parsed = parseMakeBackupArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  if (!announceTarget(SCRIPT)) return 1;
  const noStorage = refuseStorage(process.env);
  if (noStorage !== null) {
    console.error(`${SCRIPT}: ${noStorage}`);
    return 1;
  }
  if (!process.stdin.isTTY) {
    console.error(`${SCRIPT}: this has to be a terminal: it asks for the backup key.`);
    return 1;
  }

  const { lookAtFolder, readAbout } = await import("../src/jobs/backup-files");
  const { commitHere, copyCode } = await import("../src/jobs/backup-code");
  const { findPrograms, PROGRAMS_NEEDED } = await import("../src/jobs/backup-postgres");
  const { addressOf } = await import("../src/jobs/database-address");
  const { keyOf, newBackupKey } = await import("../src/jobs/backup-lock");
  const { beginFolder, makeBackup } = await import("../src/jobs/make-backup");
  const { openBackup, tryBackup } = await import("../src/jobs/restore-backup");
  const { getStorage } = await import("../src/storage");

  return withDatabase(async () => {
    const place = await lookAtFolder(parsed.to, process.cwd());
    if (place.kind === "refused") {
      console.error(`${SCRIPT}: ${place.why}`);
      return 1;
    }
    const programs = findPrograms(parsed.postgres);
    if (programs === null || programs.version < PROGRAMS_NEEDED) {
      console.error(`${SCRIPT}: ${NO_PROGRAMS}`);
      return 1;
    }

    const about = place.kind === "ours" ? await readAbout(place.path) : null;
    if (about === null) for (const line of NEW_FOLDER) console.log(line);
    const entry = await promptHidden(about === null ? "Backup key (hidden), or Enter: " : "Backup key (hidden): ");
    if (entry === null) return stopped();
    const made = about === null && entry.trim() === "" ? await newBackupKey() : null;
    if (made !== null) {
      for (const line of NEW_KEY.before) console.log(line);
      console.log(made.secret);
      for (const line of NEW_KEY.after) console.log(line);
      for (let tries = 3; ; tries -= 1) {
        const typedBack = tries > 0 ? await promptHidden("Backup key (hidden): ") : null;
        if (typedBack === null) return stopped();
        if (typedBack.trim() === made.secret) break;
        console.error("That is another line than the one above. Look at what the password manager saved.");
      }
    }
    const key = made ?? (await keyOf(entry, about?.lockedFor ?? null));
    if (typeof key === "string") {
      console.error(`${SCRIPT}: ${key}`);
      return 1;
    }
    if (about === null) await beginFolder(place.path, key.lockedFor);

    console.log(`copying to ${place.path}…`);
    const backup = await makeBackup({
      folder: place.path,
      key,
      programs,
      database: addressOf(process.env["PLATFORM_DATABASE_URL"])!,
      storage: getStorage(),
      code: { commit: commitHere(), copy: copyCode },
      say: (line) => console.log(`  ${line}`),
    });
    console.log(`Made "${backup.name}": ${backupInWords(backup.manifest)}; new on the disk: ${backup.fetched.files}.`);
    if (!backup.codeCopied) console.log("The program itself could not be copied beside it (is git on this computer?). It is on GitHub all the same.");
    if (!backup.writtenDown) console.log("It could not be written down in Fortleva, so the reminder of the next one may come too early.");
    for (const line of missingInWords(backup.manifest)) console.log(line);

    console.log(TRYING);
    const opened = await openBackup(place.path, key.secret, backup.name);
    if (typeof opened === "string") {
      console.error(`${SCRIPT}: the backup is made and cannot be opened: ${opened}`);
      return 1;
    }
    const wrong = await tryBackup(opened, programs);
    for (const line of someOf(wrong)) console.error(`  WRONG: ${line}`);
    if (wrong.length > 0) return 1;
    console.log("Tried: all of it opens, and is what was copied. Unplug the disk and put it away.");
    return backup.manifest.missing.length > 0 ? 2 : 0;
  });
}

function stopped(): number {
  console.error(`${SCRIPT}: stopped — nothing was copied.`);
  return 1;
}

runOperatorScript(
  SCRIPT,
  main,
  "Nothing in Fortleva was changed. The files that did arrive are whole and stay: run it again, and it goes on from there.",
);

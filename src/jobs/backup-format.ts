import { z } from "zod";

/**
 * WHAT A BACKUP IS (C118; RUNBOOK §4): everything Fortleva holds, database and
 * files, in one folder on a disk of the operator's own, for the day the hosting,
 * the storage or an account with either of them is gone.
 *
 *     READ ME FIRST.txt         how to open it, with Fortleva's script or without
 *     fortleva-backup.json      which key the folder is locked with (its public half)
 *     fortleva-code.bundle      the program itself, which is public (`./backup-code`)
 *     files/<workspace>/<file>.age     every stored file, once
 *     2027-01-31 09.15/database.age    PostgreSQL's own dump (`pg_dump`, custom format)
 *     2027-01-31 09.15/manifest.age    what is in the dump, counted, and the files it knows
 *     2027-01-31 09.15/seal.txt        that it was made by whoever has the key (`sealOf`)
 *
 * ALL THE DATA IS LOCKED, in the open format `age` (age-encryption.org), because
 * the disk lies in a drawer and holds other people's names, hours and contracts.
 * Only the secret half of the key opens it, and that is kept in the password
 * manager. Both formats are other people's, with tools of their own: whoever
 * helps on the day needs nothing from this repository.
 *
 * Pure: `./backup-lock` locks, `./backup-postgres` speaks to the database,
 * `./make-backup` and `./restore-backup` put it together.
 */
export const BACKUP_FORMAT = 1;

export const README_FILE = "READ ME FIRST.txt";
export const ABOUT_FILE = "fortleva-backup.json";
export const CODE_FILE = "fortleva-code.bundle";
export const FILES_FOLDER = "files";
export const DUMP_FILE = "database.age";
export const MANIFEST_FILE = "manifest.age";
export const SEAL_FILE = "seal.txt";
/** Behind the name of a file whose contents were not what was uploaded. */
export const DIFFERS = ".differs";
/** On a backup that is being made, and on one that was broken off. */
export const UNFINISHED = " (unfinished)";

/**
 * Tables whose rows stay out: who is signed in, and the links and codes waiting
 * to be used. A backup that held them would sign its finder in, and a Fortleva
 * brought back begins with everybody signed out.
 */
export const LEFT_OUT = ["session", "verification", "contact_session", "contact_verification"] as const;

export const aboutSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  /** The public half: locks, and opens nothing. */
  lockedFor: z.string().startsWith("age1"),
  begunAt: z.iso.datetime(),
});
export type About = z.infer<typeof aboutSchema>;

const storedFileSchema = z.object({
  /** Its name in the storage: `<workspace>/<file>`. */
  key: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  contentType: z.string(),
});
export type StoredFile = z.infer<typeof storedFileSchema>;

export const manifestSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  madeAt: z.iso.datetime(),
  /** The version of Fortleva's code that made it, when it could be told. */
  commit: z.string().nullable(),
  database: z.object({
    /** PostgreSQL's major version. */
    version: z.number().int(),
    lastMigration: z.string(),
    /** Every table and how many rows of it are in the dump. */
    rows: z.record(z.string(), z.number().int().nonnegative()),
    /** Every rule the database keeps by itself, one line each (`./backup-postgres`). */
    rules: z.array(z.string()),
  }),
  dump: z.object({ bytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  files: z.array(storedFileSchema),
  /** Files the database names and the storage did not have. */
  missing: z.array(z.string()),
});
export type Manifest = z.infer<typeof manifestSchema>;

const two = (n: number): string => String(n).padStart(2, "0");

/** A backup's folder: the time on the operator's own clock, in an order that sorts. A colon is no character for Windows. */
export const backupName = (at: Date): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}`;

const BACKUP_NAME = /^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}$/;

/** The finished backups among the names in a folder, oldest first, and the ones broken off. */
export function backupsAmong(names: readonly string[]): { readonly finished: string[]; readonly unfinished: string[] } {
  return {
    finished: names.filter((n) => BACKUP_NAME.test(n)).sort(),
    unfinished: names.filter((n) => n.endsWith(UNFINISHED) && BACKUP_NAME.test(n.slice(0, -UNFINISHED.length))).sort(),
  };
}

/**
 * What differs between the database a backup was made of and the one it was
 * brought back into; empty when nothing does. Tables and rows first: a missing
 * rule is of no interest where the rows are gone. An extension that is only new is
 * the new server's own and takes nothing away.
 */
export function differences(
  made: Pick<Manifest["database"], "rows" | "rules">,
  now: Pick<Manifest["database"], "rows" | "rules">,
): string[] {
  const out: string[] = [];
  for (const table of [...new Set([...Object.keys(made.rows), ...Object.keys(now.rows)])].sort()) {
    const [before, after] = [made.rows[table], now.rows[table]];
    if (before === after) continue;
    if (after === undefined) out.push(`the table ${table} is missing`);
    else if (before === undefined) out.push(`the table ${table} is new`);
    else out.push(`${table}: ${after} rows instead of ${before}`);
  }
  const [had, has] = [new Set(made.rules), new Set(now.rules)];
  for (const rule of made.rules) if (!has.has(rule)) out.push(`missing: ${rule}`);
  for (const rule of now.rules) if (!had.has(rule) && !rule.startsWith("extension ")) out.push(`new: ${rule}`);
  return out;
}

/** 1 234 567 bytes as somebody reads them. */
export function sizeInWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Lies in the folder, unlocked, for whoever finds it or has to use it without us. */
export const README = `FORTLEVA: A BACKUP
==================

The data in this folder is locked. The key that opens it is one line that begins
with AGE-SECRET-KEY-PQ-1. It is in the owner's password manager under "Fortleva
backup key", and nowhere in this folder. Without it nobody can open anything
here, the owner included.

Do not rename or move anything in here. A folder with a date is one backup of
the database. "files" holds the stored files, which all backups share: do not
delete it. A folder whose name ends with (unfinished) was broken off and can be
deleted. A file whose name ends with .differs was found with other contents than
were uploaded once; it is kept because there was nothing else.


BRINGING IT BACK, WITH FORTLEVA'S OWN SCRIPT

Take the program from https://github.com/azcheema/fortleva. Its docs/RUNBOOK.md,
chapter 4, "Bringing a backup back", has every step. It refuses a backup that
was not made with the key, which it tells by "seal.txt".

Should GitHub be gone, the program is in this folder too:

    git clone fortleva-code.bundle fortleva

It asks for the key. So use this copy only if the disk was never in the hands of
a stranger, who could have put another program here.


BRINGING IT BACK WITHOUT IT

The locked files are in the format "age" (https://age-encryption.org, version
1.3 or newer). Save the key as key.txt, and:

    age -d -i key.txt -o database.dump "<date>/database.age"
    age -d -i key.txt -o manifest.json "<date>/manifest.age"

Delete key.txt and what you have opened when you are done with it.

database.dump is a dump of PostgreSQL 18 (pg_dump, custom format), read by
pg_restore. Before it goes into an empty database, that server needs two roles,
or the rules that keep one company's data from another's are not brought along:

    CREATE ROLE app_runtime LOGIN;
    CREATE ROLE app_platform LOGIN BYPASSRLS;

The database's clock must be UTC, or every time that is written is wrong:

    ALTER DATABASE <name> SET timezone TO 'UTC';

manifest.json lists the stored files with their type and checksum. Each lies
under "files" with its own name and .age behind it.

The logins in the vault are locked a second time, with the server's own
encryption key, which is in the password manager too.
`;

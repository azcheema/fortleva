import type { Manifest } from "./backup-format";
import { sizeInWords } from "./backup-format";
import { parseOperatorArgs } from "./operator-cli";

/**
 * MAKING A BACKUP AND BRINGING ONE BACK, as pure rules: what the operator types
 * after the two commands, what their window has to say, and what they are told
 * (C118; RUNBOOK §4). `./make-backup` and `./restore-backup` do the work.
 */
type NotRun = { readonly kind: "help" } | { readonly kind: "error"; readonly message: string };

export type MakeBackupArgs = NotRun | { readonly kind: "run"; readonly to: string; readonly postgres: string | undefined };

export function parseMakeBackupArgs(argv: readonly string[]): MakeBackupArgs {
  const parsed = parseOperatorArgs(argv, { values: ["to", "postgres"], switches: [] });
  if (parsed.kind !== "run") return parsed;
  const { to, postgres } = parsed.values;
  if (!to?.trim()) return { kind: "error", message: "--to is required: the folder the backups lie in, on a disk of your own." };
  return { kind: "run", to, postgres };
}

export type RestoreBackupArgs =
  | NotRun
  | {
      readonly kind: "run";
      readonly from: string;
      /** The folder with the date; the newest finished one otherwise. */
      readonly backup: string | undefined;
      /** Only try it. */
      readonly check: boolean;
      /** One of the two parts; both otherwise. */
      readonly only: "database" | "files" | null;
      readonly postgres: string | undefined;
      readonly yes: boolean;
    };

export function parseRestoreBackupArgs(argv: readonly string[]): RestoreBackupArgs {
  const parsed = parseOperatorArgs(argv, { values: ["from", "backup", "only", "postgres"], switches: ["check", "yes"] });
  if (parsed.kind !== "run") return parsed;
  const { from, backup, only, postgres } = parsed.values;
  const check = parsed.switches.has("check");
  if (!from?.trim()) return { kind: "error", message: "--from is required: the folder the backups lie in." };
  if (only !== undefined && only !== "database" && only !== "files") return { kind: "error", message: "--only takes database or files." };
  if (check && (only !== undefined || parsed.switches.has("yes"))) {
    return { kind: "error", message: "--check only tries the backup, all of it, and changes nothing: it goes with neither --only nor --yes." };
  }
  return { kind: "run", from, backup: backup?.trim(), check, only: only ?? null, postgres, yes: parsed.switches.has("yes") };
}

type Env = Readonly<Record<string, string | undefined>>;
const STORAGE = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"] as const;

/**
 * What a program of somebody else's sees of this window (`pg_dump`, `pg_restore`,
 * `git`): everything but Fortleva's own addresses, and whatever is called a key, a
 * secret, a token or a password. Nor PostgreSQL's settings: a stray PGOPTIONS or
 * PGSERVICE would win over what it is told.
 */
export const forOtherPrograms = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !/^(?:PG[A-Z]|R2_)|(?:^|_)(?:DATABASE_URL|DIRECT_URL|(?:KEY|SECRET|TOKEN|PASSWORD)S?)(?:_|$)/i.test(name)),
  ) as NodeJS.ProcessEnv;

/** Why this window cannot reach the file storage, or null. */
export function refuseStorage(env: Env): string | null {
  const missing = STORAGE.filter((name) => !env[name]);
  return missing.length === 0
    ? null
    : `this window does not say where the files are stored: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not set in it (RUNBOOK §4).`;
}

export const NO_PROGRAMS =
  "PostgreSQL's own programs, pg_dump and pg_restore, version 18 or newer, are not on this computer. Get the installer from " +
  "https://www.postgresql.org/download/windows/ and tick only \"Command Line Tools\". If they are somewhere else, say where with --postgres.";

/** Said when a folder gets its first backup. */
export const NEW_FOLDER = [
  "There is no backup in this folder yet, so it needs a key. If you have one from another disk, paste it now.",
  "Otherwise press Enter, and a new one is made.",
] as const;

/** Around the one line that shows a new key. */
export const NEW_KEY = {
  before: [
    "",
    "This is the backup key. Whoever has it can open every backup in this folder, and without it nobody can, you included.",
    "Save it in your password manager NOW, as \"Fortleva backup key\". It is shown only this once:",
    "",
  ],
  after: ["", "Then paste it back from the password manager, which shows that it was saved."],
} as const;

/** Said when the backup is made and its trial begins, which on a full disk takes a while. */
export const TRYING = "Trying it now: opening and reading all of it. (Ctrl+C stops the trying; the backup stays.)";

const things = (n: number, one: string, many: string): string => `${n.toLocaleString("en-US").replaceAll(",", " ")} ${n === 1 ? one : many}`;

/** What a backup holds, in one line. */
export function backupInWords(manifest: Manifest): string {
  const rows = Object.values(manifest.database.rows).reduce((sum, n) => sum + n, 0);
  const files = manifest.files.length - manifest.missing.length;
  const bytes = manifest.files.reduce((sum, f) => sum + f.bytes, 0);
  return `${things(Object.keys(manifest.database.rows).length, "table", "tables")}, ${things(rows, "row", "rows")}, ${things(files, "file", "files")} (${sizeInWords(bytes)})`;
}

/**
 * The stored files a backup could not get as they were uploaded. When that is every
 * one of them, the files are hardly gone: the window names another storage.
 */
export function missingInWords(manifest: Pick<Manifest, "files" | "missing">): string[] {
  const { files, missing } = manifest;
  if (missing.length === 0) return [];
  return [
    ...someOf(missing).map((file) => `  NOT in the storage as it was uploaded: ${file}`),
    ...(missing.length === files.length
      ? [
          "  That is EVERY stored file. Does R2_BUCKET in this window name the right storage? If not, delete this backup, set the right one",
          "  and run it again.",
        ]
      : []),
  ];
}

/** At most so many of a list, and how many more there are. */
export function someOf(lines: readonly string[], most = 20): string[] {
  return lines.length <= most ? [...lines] : [...lines.slice(0, most), `… and ${lines.length - most} more`];
}

/**
 * What comes after the database was brought back; the files alone need nothing of
 * it. A trial goes the same way, and must end before the last step: production on
 * the copy, and the copy deleted with the trial, would be the end of both.
 */
export const AFTER_BRINGING_BACK = [
  "Now, in this same window (RUNBOOK §4 has each step):",
  "  1. pnpm exec prisma migrate deploy                what the program has learned since that backup",
  "     pnpm exec prisma db seed",
  "  2. pnpm exec tsx scripts/set-role-passwords.ts    two new addresses, for this database alone",
  "  3. $env:DATABASE_URL and $env:PLATFORM_DATABASE_URL = those two",
  "  4. pnpm exec tsx scripts/check-keys.ts            the two keys, tried on what came back",
  "  5. pnpm exec tsx scripts/after-restore.ts         ends what must not happen a second time, and lists what you must do",
  "IS THIS A TRIAL? Then that was all: nothing of it goes into Vercel or the password manager.",
  "Is it for real? Save the two addresses in the password manager and give them to Vercel, Redeploy, Promote.",
] as const;

/** What became of the files: a sentence for each that did not come back, by whose fault that is. */
export type FilesBrought = {
  readonly brought: number;
  readonly there: number;
  /** What this disk could not give. */
  readonly unread: readonly string[];
  /** What the storage would not take, or not answer about. */
  readonly refused: readonly string[];
};

/** Said last of all, when some files did not come back; null when none is missing. */
export function filesNotBack({ brought, unread, refused }: FilesBrought): string | null {
  if (refused.length + unread.length === 0) return null;
  return [
    refused.length > 0 && brought === 0
      ? "the storage took none of the files it lacks. If it took others a moment ago, the reason stands above, behind NOT TAKEN; if it never " +
        "took one, look at the four R2_ settings in this window, and whether that key may write there. Then run it again with --only files."
      : "some files are not back. Run it again with --only files: it goes on from there.",
    ...(unread.length > 0
      ? ["What this disk does not give a second time either is damaged on it: take that from another disk, if there is one, or go on without it."]
      : []),
  ].join(" ");
}

export const AFTER_FILES_ALONE = [
  "If this is a new storage, give Vercel its four R2_ settings, then Redeploy and Promote (RUNBOOK §4).",
] as const;

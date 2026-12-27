import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Readable } from "node:stream";

import { LEFT_OUT, type Manifest } from "./backup-format";
import { forOtherPrograms } from "./backup-policy";
import type { DatabaseAddress } from "./database-address";

/**
 * A BACKUP'S SIDE OF THE DATABASE (`./backup-format`): PostgreSQL's own two
 * programs, `pg_dump` and `pg_restore`, and the questions whose answers must be
 * the same before and after.
 *
 * WHY THEIR PROGRAMS and not a copy of our own making: they bring along what is
 * not a row — the policies that keep one company's data from another's, the
 * triggers, the grants — and anybody who knows PostgreSQL can read what they
 * write.
 */

/**
 * The address as PostgreSQL's programs read it: from the environment, since a
 * command line is in every process listing. Off this machine the line must be
 * encrypted AND the server must prove, over that same line, that it knows the
 * password (`channel binding`): somebody in between cannot. The certificate is
 * not asked for beside it, because on Windows these programs find none of the
 * system's to hold it against (tried, 2026-12-27).
 */
const environmentFor = (at: DatabaseAddress): NodeJS.ProcessEnv => ({
  ...forOtherPrograms(process.env),
  PGHOST: at.host,
  PGPORT: String(at.port),
  PGUSER: at.user,
  PGPASSWORD: at.password,
  PGDATABASE: at.database,
  PGCONNECT_TIMEOUT: "30",
  ...(at.local ? {} : { PGSSLMODE: "require", PGCHANNELBINDING: "require" }),
});

export type PostgresPrograms = { readonly dump: string; readonly restore: string; readonly version: number };

const PLACES: readonly string[] = [
  ...["18", "19", "20"].map((v) => `C:\\Program Files\\PostgreSQL\\${v}\\bin`),
  ...["18", "19", "20"].map((v) => `/usr/lib/postgresql/${v}/bin`),
  "/opt/homebrew/opt/libpq/bin",
];

/** The version of the hosting's database, which an older `pg_dump` refuses to read. */
export const PROGRAMS_NEEDED = 18;

/**
 * The two programs, from the folder that is named, from this window's path, or from
 * where they are usually put. An older pair answers only when there is no other.
 */
export function findPrograms(folder?: string): PostgresPrograms | null {
  const ending = process.platform === "win32" ? ".exe" : "";
  const tries = folder === undefined ? [null, ...PLACES] : [folder];
  let old: PostgresPrograms | null = null;
  for (const place of tries) {
    const [dump, restore] = ["pg_dump", "pg_restore"].map((name) => (place === null ? name : join(place, `${name}${ending}`))) as [
      string,
      string,
    ];
    if (place !== null && !existsSync(dump) && !existsSync(join(place, "pg_dump"))) continue;
    const [env, encoding] = [forOtherPrograms(process.env), "utf8"] as const;
    const said = [dump, restore].map((program) => spawnSync(program, ["--version"], { env, encoding, windowsHide: true }).stdout ?? "");
    const versions = said.map((line) => Number(/ (\d+)(?:\.|beta|rc|devel| |$)/.exec(line)?.[1]));
    if (!versions[0] || versions[0] !== versions[1]) continue;
    const found = { dump, restore, version: versions[0] };
    if (found.version >= PROGRAMS_NEEDED) return found;
    old ??= found;
  }
  return old;
}

/** A program of PostgreSQL's ended with something else than 0. What it said is English and names no password. */
export class PostgresProgramFailed extends Error {
  override name = "PostgresProgramFailed";
}

type Running = { readonly out: Readable; readonly in: NodeJS.WritableStream; readonly done: Promise<void>; readonly stop: () => void };

function run(program: string, args: readonly string[], at: DatabaseAddress | null): Running {
  const child = spawn(program, args, {
    env: at === null ? forOtherPrograms(process.env) : environmentFor(at),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let said = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    if (said.length < 4000) said += chunk;
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new PostgresProgramFailed(`${program.replace(/^.*[\\/]/, "")} ended with ${code}: ${said.trim()}`));
    });
  });
  // Looked at by whoever waits for it; until then a failure is not "unhandled".
  done.catch(() => {});
  return { out: child.stdout, in: child.stdin, done, stop: () => void child.kill() };
}

/** The dump, as it comes. It is whole only once this has ended without throwing. */
export async function* dumpOf(programs: PostgresPrograms, at: DatabaseAddress, snapshot: string): AsyncGenerator<Uint8Array> {
  const dump = run(
    programs.dump,
    ["--format=custom", `--snapshot=${snapshot}`, "--no-password", ...LEFT_OUT.map((table) => `--exclude-table-data=public.${table}`)],
    at,
  );
  dump.in.end();
  try {
    yield* dump.out as AsyncIterable<Uint8Array>;
    await dump.done;
  } finally {
    // Whoever was reading has given up (a full disk): so does the program.
    dump.stop();
  }
}

/** Feeds the dump to `pg_restore` and answers with what it printed. A dump that breaks off is the error, not what the program made of it. */
async function restoreWith(
  programs: PostgresPrograms,
  args: readonly string[],
  at: DatabaseAddress | null,
  dump: AsyncIterable<Uint8Array>,
  keep: boolean,
): Promise<string> {
  const restore = run(programs.restore, args, at);
  let printed = "";
  const reading = (async () => {
    restore.out.setEncoding("utf8");
    for await (const chunk of restore.out as AsyncIterable<string>) if (keep) printed += chunk;
  })();
  // It may have read all it wants (`--list`) before the dump is at its end.
  let closed = false;
  restore.in.on("error", () => {
    closed = true;
  });
  for await (const chunk of dump) {
    if (closed) continue;
    if (!restore.in.write(chunk)) {
      await new Promise<void>((resolve) => {
        const go = () => {
          restore.in.off("drain", go);
          restore.in.off("close", go);
          restore.in.off("error", go);
          resolve();
        };
        restore.in.once("drain", go);
        restore.in.once("close", go);
        restore.in.once("error", go);
      });
    }
  }
  restore.in.end();
  await reading;
  await restore.done;
  return printed;
}

/**
 * The dump's own table of contents without the lines that cannot be brought
 * anywhere else: DEFAULT ACL is what a server's roles grant on tables to come,
 * and names the roles of the server it was made on (Neon's `cloud_admin`).
 * `AFTER_RESTORE` puts back the one that is Fortleva's own.
 */
export async function contentsToRestore(programs: PostgresPrograms, dump: AsyncIterable<Uint8Array>): Promise<string> {
  const list = await restoreWith(programs, ["--list"], null, dump, true);
  return list
    .split(/\r?\n/)
    .filter((line) => !/^\d+; \d+ \d+ DEFAULT ACL /.test(line))
    .join("\n");
}

/** Reads the whole dump and puts it nowhere: every row in it can be unpacked. */
export const readThrough = async (programs: PostgresPrograms, dump: AsyncIterable<Uint8Array>): Promise<void> => {
  await restoreWith(programs, ["--file=-"], null, dump, false);
};

/** All of it, or nothing: one transaction, which the first error ends. */
export const restoreInto = async (
  programs: PostgresPrograms,
  at: DatabaseAddress,
  contentsFile: string,
  dump: AsyncIterable<Uint8Array>,
): Promise<void> => {
  await restoreWith(
    programs,
    ["--no-owner", "--no-password", "--single-transaction", "--exit-on-error", `--use-list=${contentsFile}`, `--dbname=${at.database}`],
    at,
    dump,
    false,
  );
};

/** Asks the database one question. Prisma's and `pg`'s own answer the same way once they are told what they ask. */
export type Ask = <T>(sql: string) => Promise<T[]>;

/** The two roles the application signs in with. A dump holds what is granted to them, and not them. */
export const ROLES_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN CREATE ROLE app_runtime LOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_platform') THEN CREATE ROLE app_platform LOGIN; END IF;
END
$$;
ALTER ROLE app_runtime NOBYPASSRLS NOCREATEDB NOCREATEROLE;
ALTER ROLE app_platform BYPASSRLS NOCREATEDB NOCREATEROLE;`;

/** What a dump cannot hold, for the database it was brought into. */
export const AFTER_RESTORE_SQL = `
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_platform;
DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC'); END $$;`;

const ROWS_SQL = `
SELECT tablename AS "table",
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text AS "rows"
  FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;

/**
 * Every rule the database keeps by itself, one line each. By name, kind and
 * reach, and a function by its text; not the text of a check or a policy, which
 * PostgreSQL writes in other words once it has read it back.
 */
const RULES_SQL = `
WITH ours AS (
  SELECT c.oid, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, c.relacl
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
), who AS (
  SELECT oid, rolname FROM pg_roles WHERE rolname IN ('app_runtime', 'app_platform') UNION ALL SELECT 0, 'everybody'
), functions AS (
  SELECT p.* FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
)
SELECT rule FROM (
  SELECT format('row security %s: %s%s', relname, CASE WHEN relrowsecurity THEN 'on' ELSE 'off' END, CASE WHEN relforcerowsecurity THEN ', forced' ELSE '' END) AS rule
    FROM ours WHERE relkind IN ('r', 'p')
  UNION ALL
  SELECT format('policy %s.%s: %s, %s, for %s', o.relname, p.polname, CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END, p.polcmd,
                coalesce((SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname) FROM pg_roles r WHERE r.oid = ANY (p.polroles)), 'everybody'))
    FROM pg_policy p JOIN ours o ON o.oid = p.polrelid
  UNION ALL
  SELECT format('trigger %s.%s: %s, %s, %s', o.relname, t.tgname, f.proname, t.tgtype, t.tgenabled)
    FROM pg_trigger t JOIN ours o ON o.oid = t.tgrelid JOIN pg_proc f ON f.oid = t.tgfoid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT format('function %s(%s): %s', proname, pg_get_function_identity_arguments(oid),
                md5(format('%s|%s|%s|%s', prosrc, array_to_string(proconfig, ','), prosecdef, provolatile)))
    FROM functions
  UNION ALL
  SELECT format('column %s.%s: %s%s', o.relname, a.attname, format_type(a.atttypid, a.atttypmod), CASE WHEN a.attnotnull THEN ', required' ELSE '' END)
    FROM pg_attribute a JOIN ours o ON o.oid = a.attrelid WHERE o.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT format('constraint %s.%s: %s%s', o.relname, k.conname, k.contype, CASE WHEN k.convalidated THEN '' ELSE ', not checked' END)
    FROM pg_constraint k JOIN ours o ON o.oid = k.conrelid
  UNION ALL
  SELECT format('index %s on %s%s%s', i.relname, o.relname, CASE WHEN x.indisunique THEN ', unique' ELSE '' END, CASE WHEN x.indisvalid THEN '' ELSE ', broken' END)
    FROM pg_index x JOIN ours o ON o.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid
  UNION ALL
  SELECT format('type %s: %s', t.typname, string_agg(e.enumlabel, ', ' ORDER BY e.enumsortorder))
    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' GROUP BY t.typname
  UNION ALL
  SELECT format('grant on %s to %s: %s', o.relname, w.rolname, string_agg(g.privilege_type, ', ' ORDER BY g.privilege_type))
    FROM ours o, LATERAL aclexplode(o.relacl) g JOIN who w ON w.oid = g.grantee GROUP BY o.relname, w.rolname
  UNION ALL
  SELECT format('grant on %s.%s to %s: %s', o.relname, a.attname, w.rolname, string_agg(g.privilege_type, ', ' ORDER BY g.privilege_type))
    FROM pg_attribute a JOIN ours o ON o.oid = a.attrelid, LATERAL aclexplode(a.attacl) g JOIN who w ON w.oid = g.grantee GROUP BY o.relname, a.attname, w.rolname
  UNION ALL
  SELECT format('grant on %s(%s) to %s', f.proname, pg_get_function_identity_arguments(f.oid), w.rolname)
    FROM functions f, LATERAL aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) g JOIN who w ON w.oid = g.grantee
  UNION ALL
  SELECT format('grant on tables to come to %s: %s', w.rolname, string_agg(g.privilege_type, ', ' ORDER BY g.privilege_type))
    FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, LATERAL aclexplode(d.defaclacl) g JOIN who w ON w.oid = g.grantee
   WHERE n.nspname = 'public' AND d.defaclobjtype = 'r' GROUP BY w.rolname
  UNION ALL
  SELECT format('role %s: %s%s', rolname, CASE WHEN rolbypassrls THEN 'sees every workspace' ELSE 'sees one workspace' END,
                CASE WHEN rolsuper OR rolcreaterole OR rolcreatedb THEN ', and may do too much' ELSE '' END)
    FROM pg_roles WHERE rolname IN ('app_runtime', 'app_platform')
  UNION ALL
  SELECT format('extension %s', extname) FROM pg_extension
) every_rule ORDER BY rule COLLATE "C"`;

/** The facts a backup writes down of its database, and what they are held against once it was brought back. */
export async function readDatabase(ask: Ask): Promise<Manifest["database"]> {
  const rows: Record<string, number> = {};
  for (const row of await ask<{ table: string; rows: string }>(ROWS_SQL)) rows[row.table] = Number(row.rows);
  const rules = (await ask<{ rule: string }>(RULES_SQL)).map((row) => row.rule);
  const [{ version } = { version: 0 }] = await ask<{ version: number }>("SELECT current_setting('server_version_num')::int / 10000 AS version");
  const [last] = await ask<{ name: string }>(
    "SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1",
  );
  return { version, lastMigration: last?.name ?? "", rows, rules };
}

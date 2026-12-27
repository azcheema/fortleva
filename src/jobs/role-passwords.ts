import { randomBytes } from "node:crypto";

import type pg from "pg";

import { addressOf, clientFor, hangUp, type DatabaseAddress } from "./database-address";
import { APP_ROLES, addressFor, type RolesFound } from "./role-passwords-policy";

/**
 * The two roles' passwords, given anew (`./role-passwords-policy` says when and at
 * what price). Run by the operator through `scripts/set-role-passwords.ts`, as the
 * database's OWNER, by nothing in the product (`src/db/import-boundary.test.ts`).
 * It leaves no line in Fortleva's own log: it works beside the application, on the
 * evening before there is one too.
 *
 * `roles` is for this job's own database test, which may not touch the two that
 * every other test signs in with.
 */
const as = async <T>(at: DatabaseAddress, work: (client: pg.Client) => Promise<T>): Promise<T> => {
  const client = clientFor(at);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await hangUp(client);
  }
};

/** What stands there now, and who is using it. Changes nothing. */
export async function readRoles(owner: string, roles: readonly string[] = APP_ROLES): Promise<RolesFound> {
  return as(addressOf(owner)!, async (client) => {
    const one = async <T>(sql: string, values: unknown[] = []): Promise<T> => (await client.query(sql, values)).rows[0] as T;
    const { have } = await one<{ have: string[] }>("SELECT coalesce(array_agg(rolname::text), '{}') AS have FROM pg_roles WHERE rolname = ANY ($1)", [roles]);
    // To all of the server's databases: a new password is new in each of them.
    const { connections, elsewhere } = await one<{ connections: number; elsewhere: number }>(
      `SELECT count(*)::int AS connections, count(*) FILTER (WHERE datname IS DISTINCT FROM current_database())::int AS elsewhere
         FROM pg_stat_activity WHERE usename = ANY ($1)`,
      [roles],
    );
    const { made, hidden } = await one<{ made: boolean; hidden: boolean }>(
      "SELECT to_regclass('public.tenant') IS NOT NULL AS made, coalesce(row_security_active(to_regclass('public.tenant')::oid), false) AS hidden",
    );
    // Row security answers an owner it applies to with no row at all, which reads like an empty database.
    const workspaces = !made ? 0 : hidden ? null : (await one<{ n: number }>("SELECT count(*)::int AS n FROM public.tenant")).n;
    return { missing: roles.filter((role) => !have.includes(role)), workspaces, connections, elsewhere };
  });
}

/** Both at once or neither. Answers with the new addresses, which stand nowhere else. */
export async function setRolePasswords(owner: string, roles: readonly string[] = APP_ROLES): Promise<string[]> {
  // Hexadecimal: nothing that SQL or an address reads as something else.
  const made = roles.map((role) => ({ role, password: randomBytes(24).toString("hex") }));
  await as(addressOf(owner)!, async (client) => {
    await client.query("BEGIN");
    for (const { role, password } of made) await client.query(`ALTER ROLE ${client.escapeIdentifier(role)} PASSWORD ${client.escapeLiteral(password)}`);
    await client.query("COMMIT");
  });
  return made.map(({ role, password }) => addressFor(owner, role, password));
}

/** What the database or the way to it said, in one word where it has one. No address and no password stands in either. */
const reason = (e: unknown): string => {
  const { code, message } = e as { readonly code?: unknown; readonly message?: unknown };
  return typeof code === "string" ? code : typeof message === "string" ? message : "no answer";
};

/**
 * Whether the database lets each of them in, through the very host the application
 * will use: null, or why one was not at the last try. A pooler can be some seconds
 * behind.
 */
export async function tryAddresses(addresses: readonly string[], waits: readonly number[] = [0, 2, 4, 8, 14]): Promise<string | null> {
  let trouble: string | null = null;
  for (const seconds of waits) {
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    const answers = await Promise.allSettled(
      addresses.map((raw) =>
        as({ ...addressOf(raw)!, host: new URL(raw).hostname.replace(/^\[(.+)\]$/, "$1") }, async (client) => void (await client.query("SELECT 1"))),
      ),
    );
    const refused = answers.find((answer) => answer.status === "rejected");
    if (refused === undefined) return null;
    trouble = reason(refused.reason);
  }
  return trouble;
}

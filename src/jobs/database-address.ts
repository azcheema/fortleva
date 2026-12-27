import pg from "pg";

import { isLoopback } from "@/config/loopback";

/**
 * A DATABASE'S ADDRESS TAKEN APART, for the operator's scripts that speak to one as
 * its OWNER, or through PostgreSQL's own programs (`./backup-postgres`). Everything
 * else goes through `@/db`, which knows the application's two roles and no other.
 */
export type DatabaseAddress = {
  /** Host and database, as an operator may read them. */
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  /** This machine itself: nothing travels, so nothing has to be encrypted on the way. */
  readonly local: boolean;
};

/**
 * The parts, or null. Neon's pooled host stands in front of its plain one, and only
 * the plain one speaks to PostgreSQL's programs.
 */
export function addressOf(raw: string | undefined): DatabaseAddress | null {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    return null;
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!/^postgres(?:ql)?:$/.test(url.protocol) || url.hostname === "" || database === "" || url.username === "") return null;
  const host = url.hostname.replace(/^([^.]+)-pooler\./, "$1.").replace(/^\[(.+)\]$/, "$1");
  return {
    name: `${host}${url.port === "" ? "" : `:${url.port}`}/${database}`,
    host,
    port: url.port === "" ? 5432 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    local: isLoopback(url.hostname),
  };
}

/** One connection to it, encrypted, and only to whoever can prove to be that host. */
export function clientFor(at: DatabaseAddress): pg.Client {
  const client = new pg.Client({
    host: at.host,
    port: at.port,
    user: at.user,
    password: at.password,
    database: at.database,
    ssl: at.local ? false : { rejectUnauthorized: true },
    // Time for a database that has to wake first, and an end all the same: a host that takes
    // the call and says nothing would be waited for without one. The scripts then say to run them again.
    connectionTimeoutMillis: 15_000,
  });
  // A line that breaks is told to whoever asked last. With nobody listening here
  // Node would end the script on the spot, before it could say how things stand.
  client.on("error", () => {});
  return client;
}

/** Hangs up. A line that has gone silent does not answer to that either, and nobody waits for it. */
export async function hangUp(client: pg.Client): Promise<void> {
  let enough: NodeJS.Timeout | undefined;
  await Promise.race([client.end().catch(() => {}), new Promise<void>((go) => void (enough = setTimeout(go, 3000)))]);
  clearTimeout(enough);
}

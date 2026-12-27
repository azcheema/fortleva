import { PrismaPg } from "@prisma/adapter-pg";
import { attachDatabasePool } from "@vercel/functions/db-connections";
import { Pool, type PoolConfig } from "pg";

import { LINK_FACTOR } from "./link-factor";
import { provenHost } from "./proven-host";

/**
 * THE CONNECTIONS OF ONE ROLE, in one running copy of the program.
 *
 *  - TWENTY, not the driver's ten. Every service call is a transaction of its own and
 *    holds a connection from its start to its end, and the Time page starts ten at once
 *    beside the frame's own: one page could hold them all, and the next stood in the
 *    queue. Neon's pooler takes ten thousand of these and runs what its computer can.
 *  - TEN SECONDS to be given one, and then an error; the driver would wait for ever. A
 *    transaction gives up before that by itself (`txOptions`, `./with-tenant`): this is
 *    for the questions asked without one, a sign-in's among them, and for an address
 *    that answers nothing at all.
 *  - ONE THAT DIES WHILE THE DATABASE IS AT WORK is found out within half a minute:
 *    after ten seconds of silence the operating system knocks, and hangs up when nobody
 *    answers. (One that was dead before it was asked is given up in the system's own
 *    time, some fifteen minutes. The next rule keeps such a one from being asked.)
 *  - FIVE SECONDS unused, and it is closed. On Vercel a copy nobody asks for anything is
 *    put to sleep, its clocks with it, and Neon hangs up when its own computer goes to
 *    sleep: the first page after a pause would have been given connections that had died
 *    in the meantime. `attachDatabasePool`, the host's own, keeps the copy awake until
 *    the last of them is closed; anywhere else it does nothing.
 */
export const POOL_LIMITS = {
  max: 20,
  connectionTimeoutMillis: Math.round(10_000 * LINK_FACTOR),
  idleTimeoutMillis: 5_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
} as const satisfies PoolConfig;

export const poolFor = (connectionString: string, limits: PoolConfig = {}): Pool => {
  const pool = new Pool({ ...POOL_LIMITS, ...limits, connectionString: provenHost(connectionString) });
  attachDatabasePool(pool);
  return pool;
};

/** What Prisma asks through. The pool goes with the client: `$disconnect()` closes both. */
export const adapterFor = (pool: Pool): PrismaPg => new PrismaPg(pool, { disposeExternalPool: true });

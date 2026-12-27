import { PrismaClient } from "@/generated/prisma/client";

import { adapterFor, poolFor } from "./pool";
import { undefinedWhereGuard } from "./undefined-where-guard";
import { whereInjection } from "./where-injection";

/**
 * MODULE-PRIVATE clients (TENANCY.md §3 one-seam rule): nothing outside
 * src/db may import this file — enforced by ESLint no-restricted-imports.
 * The only exported entry points to the database are withTenant() and
 * withPlatform() in with-tenant.ts.
 */

const runtimeUrl = () => {
  const url = process.env["DATABASE_URL"];
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
};

const platformUrl = () => {
  const url = process.env["PLATFORM_DATABASE_URL"];
  if (!url) throw new Error("PLATFORM_DATABASE_URL is not set");
  return url;
};

declare global {
  var __fortlevaRuntimeClient: ReturnType<typeof buildRuntimeClient> | undefined;
  var __fortlevaPlatformClient: PrismaClient | undefined;
  var __fortlevaPulseClients: { readonly app: PrismaClient; readonly platform: PrismaClient } | undefined;
}

/**
 * Columns no read returns unless a call site opts back in explicitly
 * (DATA_MODEL.md §6.15): the COST rate ciphertext is salary-grade data —
 * only src/modules/time/rates.ts passes `omit: { amountCiphertext: false }`,
 * behind rate:view_cost ✦ + requireRecentMfa.
 *
 * `work_item.description` does NOT belong here, though it is tempting:
 * it is large, and the hot paths that read a whole row never look at it.
 * But the tenant export reads every model with a select-less
 * `findMany({})` (src/export/service.ts), so a global omit would quietly
 * drop every task description out of the member's own data export while
 * every test still passed. Size is handled where it is created instead —
 * the two full-row reads narrow themselves (src/modules/work/ordering.ts,
 * states.ts).
 */
const GLOBAL_OMIT = {
  rateCard: { amountCiphertext: true },
  // Phase 3V (DATA_MODEL.md §6.17): the vault's ciphertext — "belt two"
  // behind the class split. Only src/modules/vault opts back in, and only
  // on the read that decrypts.
  credentialSecret: { secretCiphertext: true, totpSecretCiphertext: true },
  credentialVersion: { secretCiphertext: true },
} as const;

const buildRuntimeClient = () =>
  new PrismaClient({
    adapter: adapterFor(poolFor(runtimeUrl())),
    omit: GLOBAL_OMIT,
  }).$extends(whereInjection);

/** Pooled, app_runtime (no BYPASSRLS). All tenant/portal work. */
export const runtimeClient = (globalThis.__fortlevaRuntimeClient ??= buildRuntimeClient());

/** Pooled, app_platform (BYPASSRLS — deliberate, audited). Loaded only
 * by platform-plane code paths through withPlatform(). The
 * undefined-where guard (see its module for the 2026-08-31 incident)
 * keeps the runtime API identical, so the cast back to PrismaClient is
 * the same shape-preserving cast withTenant() itself makes. */
export const getPlatformClient = (): PrismaClient =>
  (globalThis.__fortlevaPlatformClient ??= new PrismaClient({
    adapter: adapterFor(poolFor(platformUrl())),
    omit: GLOBAL_OMIT,
  }).$extends(undefinedWhereGuard) as unknown as PrismaClient);

/**
 * THE TWO THE PULSE ASKS WITH (slice 146; `./health`, and nobody else): one
 * connection for each role, and every question ends within four seconds, whether
 * the database answers or not (it has a limit of its own there). The clients above
 * set an ANSWER no limit: a question put to a connection that had died already waits
 * until the operating system gives it up, some fifteen minutes, and for as long
 * `/api/health` would say "database", however well the database is. Here such a
 * connection is closed as soon as a question put to it has run out of time. One that was inside a transaction then comes back to the pool
 * once more, and it is the NEXT question that finds it dead and closes it: which is
 * why a question that fails is asked a second time (`watch`, `src/lib/health.ts`).
 */
const pulseClient = (connectionString: string) =>
  new PrismaClient({
    adapter: adapterFor(poolFor(connectionString, { max: 1, connectionTimeoutMillis: 4_000, query_timeout: 4_000 })),
    omit: GLOBAL_OMIT,
  });
export const getPulseClients = () =>
  (globalThis.__fortlevaPulseClients ??= {
    app: pulseClient(runtimeUrl()) as unknown as PrismaClient,
    platform: pulseClient(platformUrl()) as unknown as PrismaClient,
  });

export type RuntimeClient = typeof runtimeClient;

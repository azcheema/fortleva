import type { TenantDb } from "@/db";

/**
 * ONE RUN AT A TIME PER WORKSPACE for the mail of the same day
 * (`./client-news.ts`), held until the transaction ends: two at once would each
 * make theirs. Raw SQL in a file of its own, for `contact-budget-lock.ts`'s
 * reason: the scan of what clients are read from refuses it
 * (`src/authz/portal-projections.test.ts`).
 */
export async function lockClientNews(tx: TenantDb, tenantId: string): Promise<void> {
  // `$executeRaw`: the lock returns `void`, which `$queryRaw` cannot read.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`client_news:${tenantId}`}))`;
}

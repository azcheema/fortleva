import type { TenantDb } from "@/db";
// context.ts is the pure AsyncLocalStorage helper, not the client: a
// value import from "@/db" would construct the runtime client at load,
// which the DB-free v1 unit tests (and any auth-only path) must not do.
import { currentTenantId } from "@/db/context";

import { record } from "@/audit/record";

import { decryptField } from "./root-keyring";
import { DEK_BYTES, mintFirstTenantKey } from "./tenant-key-material";

/**
 * Per-tenant envelope keys (SECURITY.md §6, DATA_MODEL.md §4/§6.17).
 * TenantKey holds a 32-byte DEK wrapped by the env root keyring (v1
 * field-encryption format); v2 ciphertext is encrypted under the DEK.
 * Created lazily on a tenant's first encrypt. Unwrapped DEKs are cached
 * per process for a bounded time; RETIRED keys stay decryptable.
 *
 * A CACHED KEY IS NOT YET A KEY THAT WAS KEPT. The first one is made inside
 * the transaction of the first secret, and goes with it if that is rolled
 * back; the next secret then makes another under the same name (`t1`). The
 * cache went on answering with the first: that secret was sealed with a key
 * no row holds, readable for the five minutes the cache lasts and never
 * again. So a cached key counts only while it is the one the row in hand was
 * unwrapped from (`dekOf`), and a read that has no row in hand asks for the
 * row when the cached key does not open what it is given (`storedTenantDek`).
 */

export type TenantDek = { keyId: string; rootKeyId: string; dek: Buffer };

const CACHE_TTL_MS = 5 * 60 * 1000;

type CacheEntry = { value: TenantDek; wrappedDek: string; expiresAt: number };
const cache = new Map<string, CacheEntry>();

const cacheKey = (tenantId: string, keyId: string) => `${tenantId}:${keyId}`;

const cached = (tenantId: string, keyId: string): CacheEntry | undefined => {
  const hit = cache.get(cacheKey(tenantId, keyId));
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(cacheKey(tenantId, keyId));
    return undefined;
  }
  return hit;
};

/** Test seam — drops every cached DEK. */
export const resetTenantDekCache = (): void => {
  cache.clear();
};

/** The tenantId argument must be the enclosing withTenant() tenant —
 * the cache is keyed by it, so a mismatch is rejected, never trusted. */
function assertContextTenant(tenantId: string): void {
  const ctx = currentTenantId();
  if (!ctx) throw new Error("tenant-key: must run inside withTenant()");
  if (ctx !== tenantId) {
    throw new Error("tenant-key: tenantId does not match the withTenant() context");
  }
}

type KeyRow = { keyId: string; rootKeyId: string; wrappedDek: string };

const unwrap = (row: KeyRow): TenantDek => {
  const dek = Buffer.from(decryptField(row.wrappedDek), "base64");
  if (dek.length !== DEK_BYTES) {
    throw new Error(`tenant-key: unwrapped DEK for "${row.keyId}" has the wrong size`);
  }
  return { keyId: row.keyId, rootKeyId: row.rootKeyId, dek };
};

/** The key a row in hand holds: the cached one only if it came out of these very bytes. */
const dekOf = (tenantId: string, row: KeyRow): TenantDek => {
  const hit = cached(tenantId, row.keyId);
  if (hit && hit.wrappedDek === row.wrappedDek) return hit.value;
  const value = unwrap(row);
  cache.set(cacheKey(tenantId, row.keyId), { value, wrappedDek: row.wrappedDek, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
};

/**
 * The tenant's ACTIVE DEK, creating the first TenantKey if none exists.
 * Concurrent first-callers race on @@unique([tenantId, keyId]); the
 * insert skips duplicates (ON CONFLICT DO NOTHING — a raised unique
 * violation would abort the enclosing transaction) and the winner's row
 * is re-read.
 */
export async function getActiveTenantDek(tx: TenantDb, tenantId: string): Promise<TenantDek> {
  assertContextTenant(tenantId);

  const active = await tx.tenantKey.findFirst({ where: { status: "ACTIVE" } });
  if (active) return dekOf(tenantId, active);

  const minted = mintFirstTenantKey();
  const rootKeyId = minted.rootKeyId;
  const created = await tx.tenantKey.createMany({
    data: [
      {
        tenantId, // == context tenant (asserted above); where-injection re-checks
        ...minted,
        status: "ACTIVE",
      },
    ],
    skipDuplicates: true,
  });
  const row = await tx.tenantKey.findFirst({ where: { status: "ACTIVE" } });
  if (!row) throw new Error("tenant-key: no ACTIVE key after create");
  if (created.count === 1) {
    await record(tx, {
      action: "tenant_key.created",
      targetType: "TenantKey",
      targetId: row.id,
      metadata: { keyId: row.keyId, rootKeyId },
    });
  }
  return dekOf(tenantId, row);
}

/** A specific tenant key by keyId, ACTIVE or RETIRED (decrypt path). */
export async function getTenantDek(
  tx: TenantDb,
  tenantId: string,
  keyId: string,
): Promise<TenantDek> {
  assertContextTenant(tenantId);
  return cached(tenantId, keyId)?.value ?? (await storedTenantDek(tx, tenantId, keyId));
}

/** The same key, read from its row whatever the cache says. */
export async function storedTenantDek(tx: TenantDb, tenantId: string, keyId: string): Promise<TenantDek> {
  assertContextTenant(tenantId);
  const row = await tx.tenantKey.findFirst({ where: { keyId } });
  if (!row) throw new Error(`tenant-key: no key "${keyId}" for this tenant`);
  return dekOf(tenantId, row);
}

import { randomBytes } from "node:crypto";

import { symmetricEncrypt } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getActiveTenantDek, resetTenantDekCache } from "@/crypto/tenant-key";
import { withTenant } from "@/db";
import { setupTenant } from "@/members/dbtest-fixture";

import { checkKeys } from "./check-keys";
import { verdictOf, type SavedKeys } from "./check-keys-policy";

/**
 * THE SAVED COPY OF THE TWO KEYS (C118) against rows the application itself locked:
 * a workspace's key as the first saved login makes it, and an authenticator as the
 * sign-in library stores one. Tried on this suite's own rows only: a shared
 * database holds others, locked with other keys.
 */
const saved = (): SavedKeys => ({
  encryptionKey: process.env["FIELD_ENCRYPTION_KEY"]!,
  encryptionKeyName: process.env["FIELD_ENCRYPTION_KEY_ID"] ?? "k1",
  signInSecret: process.env["BETTER_AUTH_SECRET"]!,
});
let t: Awaited<ReturnType<typeof setupTenant>>;
const only = () => ({ tenantIds: [t.tenantId], userIds: [t.seats.owner.userId] });
const verdict = async (copy: SavedKeys, rows = only()) => {
  const check = await checkKeys(copy, rows);
  if ("refusal" in check) throw new Error(check.refusal);
  return verdictOf(check);
};

beforeAll(async () => {
  t = await setupTenant("chkeys");
}, 60_000);

afterAll(async () => {
  await t.platform.tenantKey.deleteMany({ where: { tenantId: t.tenantId } });
  resetTenantDekCache();
  await t.cleanup();
}, 60_000);

describe("the saved copy of the two keys", () => {
  it("cannot be proven while nothing is locked", async () => {
    expect(await verdict(saved())).toBe("unproven");
  });

  it("is right for what the application locked, wrong with one key changed or misnamed, and no judge of another key's rows", async () => {
    await withTenant(t.tenantId, { type: "system" }, (tx) => getActiveTenantDek(tx, t.tenantId));
    await t.platform.twoFactor.create({
      data: {
        userId: t.seats.owner.userId,
        secret: await symmetricEncrypt({ key: saved().signInSecret, data: "JBSWY3DPEHPK3PXP" }),
        backupCodes: "unused",
      },
    });
    expect(await verdict(saved())).toBe("right");
    expect(await verdict({ ...saved(), encryptionKey: randomBytes(32).toString("base64") })).toBe("wrong");
    expect(await verdict({ ...saved(), encryptionKeyName: "another" })).toBe("wrong");
    expect(await verdict({ ...saved(), signInSecret: `${saved().signInSecret}x` })).toBe("wrong");
    const another = { ...saved(), encryptionKey: randomBytes(32).toString("base64"), encryptionKeyName: "another" };
    expect(await verdict(another)).toBe("unproven");
  });

  it("an empty list of rows is nothing, never everybody's", async () => {
    const check = await checkKeys(saved(), { tenantIds: [], userIds: [] });
    expect(check).toMatchObject({ workspaceKeys: { all: 0 }, authenticators: { all: 0 } });
  });

  it("does not ask the database about a copy that can be no key", async () => {
    expect(await checkKeys({ ...saved(), encryptionKey: "short" }, only())).toMatchObject({ refusal: expect.stringMatching(/not whole/) });
  });
});

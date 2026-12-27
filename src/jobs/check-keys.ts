import { withPlatform } from "@/db";

import { checkSavedKeys, refuseSavedKeys, type KeyCheck, type SavedKeys } from "./check-keys-policy";

/**
 * The saved copy of the two keys, tried on everything in the database that is
 * locked with them (`./check-keys-policy` says why). It reads, and changes
 * nothing. Run by the operator through `scripts/check-keys.ts`, by nothing in the
 * product (`src/db/import-boundary.test.ts`).
 *
 * `only` is for this job's own database test, which must not try its keys on
 * other people's rows.
 */
export async function checkKeys(
  saved: SavedKeys,
  only?: { readonly tenantIds: readonly string[]; readonly userIds: readonly string[] },
): Promise<KeyCheck | { readonly refusal: string }> {
  const refusal = refuseSavedKeys(saved);
  if (refusal) return { refusal };
  const rows = await withPlatform(
    { type: "system", job: "check-keys" },
    "the operator's saved copy of the two keys, tried on what they lock",
    async (tx) => ({
      workspaceKeys: await tx.tenantKey.findMany({
        where: only ? { tenantId: { in: [...only.tenantIds] } } : {},
        select: { wrappedDek: true },
      }),
      authenticators: await tx.twoFactor.findMany({
        where: only ? { userId: { in: [...only.userIds] } } : {},
        select: { secret: true },
      }),
    }),
  );
  return checkSavedKeys(saved, {
    workspaceKeys: rows.workspaceKeys.map((row) => row.wrappedDek),
    authenticators: rows.authenticators.map((row) => row.secret),
  });
}

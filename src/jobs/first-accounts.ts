import { hashPassword } from "better-auth/crypto";

import { platformAuditRow } from "@/audit/platform-record";
import { PERMISSIONS } from "@/authz/catalog";
import { withPlatform } from "@/db";
import type { Prisma } from "@/generated/prisma/client";
import { provisionTenantIn } from "@/members/provisioning";
import { moduleKey } from "@/preferences/config";

import {
  QUIET_START,
  refuseFirstAccounts,
  refuseFirstPasswords,
  refuseUsedDatabase,
  tidyFirstAccounts,
  workspaceSlug,
  type FirstAccountsInput,
  type FirstAccountsOutcome,
  type FirstPasswords,
} from "./first-accounts-policy";

/**
 * THE FIRST TWO ACCOUNTS OF A NEW DEPLOYMENT, AND THE AGENCY'S WORKSPACE
 * (C118; RUNBOOK §11). `./first-accounts-policy` says why there are two, what is
 * switched off to begin with, and what is refused. Run by the operator through
 * `scripts/first-accounts.ts` and by nothing else (`src/db/import-boundary.test.ts`).
 *
 * ALL OF IT IN ONE TRANSACTION, so that a line that drops half-way leaves an
 * empty database to try again on, and never an account without its password or
 * a workspace nobody can open. AND ONE AT A TIME: two windows that both asked
 * "is anybody here?" would both be told no.
 *
 * BOTH ADDRESSES COUNT AS CONFIRMED: there is no mail yet to confirm them
 * with, and whoever holds the database's own password is not asked to prove
 * more. A wrong owner address would send the first "new password" mail to a
 * stranger, which is why the script shows both before it asks for anything.
 *
 * AUDIT: `platform.first_accounts_made` on the console account, since nothing
 * else ever says how somebody came to hold that power, beside the workspace's
 * own `tenant.provisioned` and the seam's `platform.system_job`. Ids and
 * switches; no address, no name.
 */
const JOB = "first-accounts";

/** Thrown to roll everything back; never escapes this module. */
class Refused extends Error {}

const usedDatabase = async (tx: Prisma.TransactionClient): Promise<string | null> =>
  refuseUsedDatabase({
    users: await tx.user.count(),
    workspaces: await tx.tenant.count(),
    permissions: await tx.permission.count(),
    permissionsNeeded: PERMISSIONS.length,
  });

async function makeUser(
  tx: Prisma.TransactionClient,
  data: { email: string; name: string; platformRole: "SUPERADMIN" | null },
  password: string,
): Promise<string> {
  const { id } = await tx.user.create({
    // Never `role`: it was a plugin's own column, and that plugin read "admin"
    // in it as leave to set anybody's password.
    data: { ...data, emailVerified: true, locale: "en" },
    select: { id: true },
  });
  await tx.account.create({
    data: { userId: id, providerId: "credential", accountId: id, password },
    select: { id: true },
  });
  return id;
}

/**
 * Makes them, or — with no passwords — says whether they could be made.
 * `besideOthers` is for this job's own database test alone, whose database is
 * never empty (`first-accounts.test.ts` pins that the script does not say it).
 */
export async function makeFirstAccounts(
  raw: FirstAccountsInput,
  passwords: FirstPasswords | null,
  opts: { readonly besideOthers?: true } = {},
): Promise<FirstAccountsOutcome> {
  const input = tidyFirstAccounts(raw);
  const early = refuseFirstAccounts(input) ?? (passwords && refuseFirstPasswords(input, passwords));
  if (early) return { ok: false, refusal: early };
  const reason = `the first accounts, and the workspace ${workspaceSlug(input.workspace)}`;

  if (passwords === null) {
    const refusal = await withPlatform({ type: "system", job: JOB }, `${reason} (only looked)`, usedDatabase);
    return refusal ? { ok: false, refusal } : { ok: true };
  }

  // Outside the transaction: scrypt is slow on purpose.
  const ownerHash = await hashPassword(passwords.owner);
  const operatorHash = await hashPassword(passwords.operator);
  try {
    await withPlatform(
      { type: "system", job: JOB },
      reason,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${JOB}))`;
        const refusal = opts.besideOthers ? null : await usedDatabase(tx);
        if (refusal) throw new Refused(refusal);

        const ownerUserId = await makeUser(tx, { email: input.owner, name: input.name, platformRole: null }, ownerHash);
        const operatorId = await makeUser(
          tx,
          { email: input.operator, name: input.name, platformRole: "SUPERADMIN" },
          operatorHash,
        );
        const { tenantId } = await provisionTenantIn(tx, {
          name: input.workspace,
          slug: workspaceSlug(input.workspace),
          ownerUserId,
        });
        await tx.tenantPreference.createMany({
          data: QUIET_START.map((module) => ({ tenantId, key: moduleKey(module), value: false })),
        });
        await tx.auditEvent.create({
          data: platformAuditRow({
            action: "platform.first_accounts_made",
            actorUserId: null,
            targetType: "user",
            targetId: operatorId,
            metadata: { via: "operator", ownerUserId, tenantId, switchedOff: [...QUIET_START] },
          }),
          select: { id: true },
        });
      },
      // Some thirty statements, one after the other, over the operator's own line.
      { readOnly: false, timeoutMs: 60_000 },
    );
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.message };
    throw error;
  }
  return { ok: true };
}

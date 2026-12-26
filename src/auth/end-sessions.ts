/* eslint-disable no-restricted-imports -- sanctioned auth-layer consumer
   of the raw client (TENANCY.md §6.3): Session and Verification are
   AUTH-class rows. Its TYPE alone: the caller brings the connection. */
import type { runtimeClient } from "@/db/client";

/** The two delegates a purge touches — the raw client's, or a tenant transaction's. */
export type SessionPurgeDb = {
  readonly session: typeof runtimeClient.session;
  readonly verification: typeof runtimeClient.verification;
};

/**
 * THE ONE SIGN-OUT PURGE (slice 84), for every path that ends sessions on
 * purpose — a device signed out, "everywhere else", two-factor turned on or
 * its app replaced, an owner's sign-out or reset. It ends the sessions (all,
 * or all but `keepSessionId`) AND:
 *
 *  - **every trusted-device mark** (`trust-device-…`). A mark lets the
 *    password alone skip the second factor for thirty days, and a mark
 *    names no session or device, so it cannot be ended for one device
 *    only. The product never offers "trust this device" (no screen sends
 *    `trustDevice`), so a mark can only have been made by a direct call —
 *    somebody who once had the password AND a code. Ending them all costs
 *    a member nothing.
 *  - **every sign-in waiting for a code** (`2fa-…`, value = the user id):
 *    somebody past the password on another device. The `2fa-attempts-…`
 *    counters carry a count in `value`, so they are never matched.
 *
 * RUNBOOK §8's sign-out statement, for one account. Returns the number of
 * sessions ended.
 *
 * A file of its own, importing nothing that runs: the auth instance's own
 * plugins call it (`./factor-enrolled`), and `./account-security` imports the
 * instance.
 */
export async function endSessions(db: SessionPurgeDb, userId: string, keepSessionId: string | null): Promise<number> {
  const { count } = await db.session.deleteMany({
    where: keepSessionId === null ? { userId } : { userId, id: { not: keepSessionId } },
  });
  await endMarks(db, userId);
  return count;
}

/** The trusted-device marks and the sign-ins waiting for a code (above). */
export async function endMarks(db: SessionPurgeDb, userId: string): Promise<void> {
  await db.verification.deleteMany({
    where: {
      value: userId,
      OR: [{ identifier: { startsWith: "trust-device-" } }, { identifier: { startsWith: "2fa-" } }],
    },
  });
}

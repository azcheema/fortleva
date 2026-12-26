import { withPlatform } from "@/db";
import { COMES_AGAIN, tellOwnersMailGivenUp } from "@/notify/given-up";

/**
 * THE OWNERS' NOTICE OF MAIL THAT WAS GIVEN UP, MADE GOOD (slice 146). The worker
 * writes it once its pass is over (`outbox.ts`), when the mails themselves have
 * long been written off. Cut off before that, or without the database for that one
 * moment, it leaves mail given up that nobody hears of. So each hour the
 * workspaces are looked for that gave one up within two days, and each of their
 * owners who has not been told is.
 */
export async function runGivenUpNotices(
  /** One workspace only: a test's, whose database has everybody's. */
  only: { readonly tenantId?: string } = {},
): Promise<{ readonly told: number; readonly failed: number }> {
  const lost = await withPlatform(
    { type: "system", job: "given-up-notices" },
    "list the workspaces that gave mail up within two days, and when they last did",
    (tx) =>
      tx.emailOutbox.groupBy({
        by: ["tenantId"],
        where: {
          ...only,
          status: "DEAD",
          kind: { notIn: [...COMES_AGAIN] },
          updatedAt: { gt: new Date(Date.now() - 2 * 24 * 60 * 60_000) },
        },
        _max: { updatedAt: true },
      }),
  );
  // Owners told, and workspaces whose owners could not be.
  const out = { told: 0, failed: 0 };
  for (const { tenantId, _max } of lost) {
    const told = await tellOwnersMailGivenUp(tenantId, _max.updatedAt!);
    if (told === null) out.failed += 1;
    else out.told += told;
  }
  return out;
}

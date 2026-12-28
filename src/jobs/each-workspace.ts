import { errorTag } from "@/lib/error-tag";

/**
 * EACH WORKSPACE IN TURN, for as long as the time lasts: how a job goes over all of
 * them. One that fails is counted, logged by its id and the error's name, and keeps
 * nobody else waiting. The order is drawn anew every time, so that when the time is
 * up it is not always the same ones who are left for the next run.
 */
export async function eachWorkspace(
  job: string,
  tenantIds: readonly string[],
  budgetMs: number,
  visit: (tenantId: string) => Promise<void>,
): Promise<{ readonly failed: number; readonly outOfTime: boolean }> {
  const deadline = Date.now() + budgetMs;
  const order = [...tenantIds];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  let failed = 0;
  for (const tenantId of order) {
    if (Date.now() >= deadline) return { failed, outOfTime: true };
    try {
      await visit(tenantId);
    } catch (e) {
      failed += 1;
      console.error(`${job}: tenant ${tenantId} failed: ${errorTag(e)}`);
    }
  }
  return { failed, outOfTime: false };
}

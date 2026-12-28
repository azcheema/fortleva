import { withPlatform } from "@/db";
import { RELEASED_AFTER_MS } from "@/documents/upload-age";
import { errorTag } from "@/lib/error-tag";
import { getStorage } from "@/storage";

/**
 * ABANDONED UPLOADS ARE RELEASED: a file presigned a day ago and never committed
 * loses its bytes, if any came, and becomes DELETED, which gives back what it held
 * of its workspace's storage. Cross-tenant by nature, so a system job under
 * `withPlatform` (audited there). One of the hourly run's (slice 122).
 *
 * THE BYTES FIRST, AND THE ROW ONLY ONCE THEY ARE GONE (slice 146). The other way
 * round, a run cut off between the two, or a storage that would not delete, left
 * bytes that nobody came back for. What the storage refuses stays PENDING for the
 * next hour, and is counted in `failed`. No commit counts on these bytes meanwhile:
 * a document's is refused from an hour earlier on, and a contract signed elsewhere
 * keeps a copy of its own (`src/documents/upload-age.ts`).
 *
 * WHAT IS LEFT SAYS NOTHING ABOUT ANYBODY (slice 153): what a file was called on
 * somebody's computer goes with its bytes, and so does the client's person who chose
 * it and never sent it.
 */

/** So many in one hour, the oldest first; the rest in the next. */
const AT_MOST = 500;

const SYSTEM = { type: "system", job: "expire-pending-uploads" } as const;

export async function expirePendingUploads(
  /** One workspace's uploads only: a test's, whose database has everybody's. */
  only: { readonly tenantId?: string } = {},
): Promise<{ expired: number; failed: number }> {
  const abandoned = await withPlatform(SYSTEM, "list the uploads presigned a day ago and never committed", (tx) =>
    tx.fileObject.findMany({
      where: { ...only, status: "PENDING", createdAt: { lt: new Date(Date.now() - RELEASED_AFTER_MS) } },
      select: { id: true, r2Key: true },
      orderBy: { createdAt: "asc" },
      take: AT_MOST,
    }),
  );
  if (abandoned.length === 0) return { expired: 0, failed: 0 };

  const storage = getStorage();
  const gone: string[] = [];
  const refusals: unknown[] = [];
  await Promise.all(
    abandoned.map((f) =>
      storage.delete(f.r2Key).then(
        () => gone.push(f.id),
        (why: unknown) => refusals.push(why),
      ),
    ),
  );
  if (refusals.length > 0) {
    console.error(`expire-pending-uploads: ${refusals.length} not deleted from the storage: ${errorTag(refusals[0])}`);
  }
  const expired =
    gone.length === 0
      ? 0
      : await withPlatform(
          SYSTEM,
          `release ${gone.length} abandoned upload(s) whose bytes are deleted`,
          async (tx) =>
            (
              await tx.fileObject.updateMany({
                where: { id: { in: gone }, status: "PENDING" },
                data: { status: "DELETED", originalFilename: null, createdByContactId: null },
              })
            ).count,
          { readOnly: false },
        );
  return { expired, failed: refusals.length };
}

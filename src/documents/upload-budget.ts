import type { TenantDb } from "@/db";
import { fail } from "@/lib/domain-error";
import type { PortalPrincipal } from "@/portal";
import { lockContactBudget } from "@/portal/contact-budget-lock";

/**
 * HOW MUCH ONE PERSON AT A CLIENT MAY SEND (slice 153): counted on the database's
 * clock from the upload rows themselves, the abandoned ones included — what is
 * bounded is how often a door to the storage is opened, and how much it may take.
 * A Postgres count behind the person's own lock, so it holds without Upstash,
 * whose bucket (`portal.document_upload`) is only the cheap filter in front.
 *
 * Sized for a photo shoot, not for a script: a person with more than this has a zip
 * file to make, or a link to send.
 */
export const UPLOADS_PER_HOUR = 100;
export const UPLOADS_PER_DAY = 300;
export const UPLOAD_BYTES_PER_DAY = 5 * 1024 ** 3;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export async function assertUploadBudget(tx: TenantDb, principal: PortalPrincipal, sizeBytes: number): Promise<void> {
  const now = await lockContactBudget(tx, "portal_upload", principal.contactId);
  const startedIn = async (ms: number) => {
    const found = await tx.fileObject.aggregate({
      where: {
        tenantId: principal.tenantId,
        createdByContactId: principal.contactId,
        createdAt: { gte: new Date(now.getTime() - ms) },
      },
      _count: { _all: true },
      _sum: { sizeBytes: true },
    });
    return { files: found._count._all, bytes: Number(found._sum.sizeBytes ?? 0n) };
  };
  const day = await startedIn(DAY_MS);
  if (day.files >= UPLOADS_PER_DAY || day.bytes + sizeBytes > UPLOAD_BYTES_PER_DAY) {
    fail("UPLOAD_RATE_LIMITED", "the day's");
  }
  if ((await startedIn(HOUR_MS)).files >= UPLOADS_PER_HOUR) fail("UPLOAD_RATE_LIMITED", "the hour's");
}

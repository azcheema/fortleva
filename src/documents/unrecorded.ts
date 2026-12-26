import { withTenant, type Principal } from "@/db";
import { errorTag } from "@/lib/error-tag";
import { getStorage } from "@/storage";

/**
 * WHEN THE RECORD OF A FILE THREW (slice 146). A file that Fortleva makes goes to
 * the storage first and is recorded after, so what throws in between leaves bytes
 * that nobody names, and they are deleted. But a throw can also be the COMMIT's
 * own answer, lost after the database had committed: the record stands, and its
 * file must too. So the record is asked for first.
 */

/** So long a COMMIT nobody heard of may still take. */
const STILL_AT_WORK_MS = 1_000;

/**
 * What stands of a record whose transaction threw: `ask` reads it, null when there
 * is none. "None" is asked for once more a moment later, for the COMMIT can still
 * be at work the first time. What cannot be asked throws, and is no "none".
 */
export async function standsAfterAll<T>(ask: () => Promise<T | null>): Promise<T | null> {
  const first = await ask();
  if (first !== null) return first;
  await new Promise((resolve) => setTimeout(resolve, STILL_AT_WORK_MS));
  return ask();
}

/**
 * Bytes nobody needs any more, deleted when what names them is gone or was never
 * written. Best effort: that stands, whatever the storage says, and the storage may
 * not even construct (no bucket configured: the browser harness). Nothing comes back
 * for bytes it would not delete, so the log names their key: ids, no name.
 */
export async function removeBytes(r2Key: string): Promise<void> {
  try {
    await getStorage().delete(r2Key);
  } catch (e) {
    console.error(`storage: bytes nobody needs any more were not deleted: ${r2Key} (${errorTag(e)})`);
  }
}

/**
 * The same of a report or an export, by its file's row. True says that it stands,
 * and the caller goes on as if the answer had come. False says that nothing was
 * recorded, and the bytes go; or that nobody could say, and they stay.
 *
 * An orphan costs storage; a record whose file is gone is lost for good (the
 * invoices' PDFs and the contracts' ask their own record: `makePdf`,
 * `src/modules/invoicing/pdf-store.ts`).
 */
export async function isRecordedAfterAll(
  tenantId: string,
  principal: Principal,
  file: { readonly id: string; readonly r2Key: string },
): Promise<boolean> {
  let row: { id: string } | null;
  try {
    row = await standsAfterAll(() =>
      withTenant(tenantId, principal, (tx) => tx.fileObject.findFirst({ where: { id: file.id }, select: { id: true } })),
    );
  } catch {
    return false;
  }
  if (row !== null) return true;
  await removeBytes(file.r2Key);
  return false;
}

/**
 * THE BROWSER'S HALF OF AN UPLOAD, for every form that sends a file: its
 * fingerprint, which the server writes down before a byte has moved, and the
 * bytes themselves, straight to the storage at the address the server signed.
 * They never pass through the app (SECURITY.md §5).
 */

/** Throws when the file cannot be read any more: moved, deleted or renamed since it was chosen. */
export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Where one file's bytes go, and the headers that were signed with the address: the storage takes them only as they stand. */
export type SignedPut = { readonly url: string; readonly headers: Readonly<Record<string, string>> };

/**
 * How long a connection may stand still before it counts as gone. A large file on
 * a slow line takes many minutes and is no failure; a minute in which not one more
 * byte left is.
 */
export const STANDSTILL_MS = 60_000;

/**
 * Sends the bytes and answers whether the storage took them. Never throws: a
 * dropped line, a refusal, a standstill and `stop` are all "no".
 *
 * `XMLHttpRequest` and not `fetch`, which cannot tell how much has gone: a client
 * sending a film from their phone sees it move.
 */
export function putFile(
  to: SignedPut,
  file: Blob,
  { onShare, stop }: { onShare?: (share: number) => void; stop?: AbortSignal } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    if (stop?.aborted) return resolve(false);
    const request = new XMLHttpRequest();
    let still: ReturnType<typeof setTimeout> | undefined;
    const abort = () => request.abort();
    const moved = () => {
      clearTimeout(still);
      still = setTimeout(abort, STANDSTILL_MS);
    };
    const done = (arrived: boolean) => {
      clearTimeout(still);
      stop?.removeEventListener("abort", abort);
      resolve(arrived);
    };
    request.upload.onprogress = (event) => {
      moved();
      if (event.lengthComputable && event.total > 0) onShare?.(event.loaded / event.total);
    };
    request.onload = () => done(request.status >= 200 && request.status < 300);
    request.onerror = () => done(false);
    request.onabort = () => done(false);
    stop?.addEventListener("abort", abort);
    try {
      request.open("PUT", to.url);
      for (const [name, value] of Object.entries(to.headers)) {
        // The length is signed as well, and only the browser may say it.
        if (name.toLowerCase() !== "content-length") request.setRequestHeader(name, value);
      }
      request.send(file);
      moved();
    } catch {
      // An address the browser will not open at all.
      done(false);
    }
  });
}

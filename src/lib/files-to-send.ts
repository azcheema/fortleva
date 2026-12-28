import { FILES_AT_ONCE, UploadRejectedError, validateUpload } from "@/documents/allowlist";

/**
 * WHAT SOMEBODY PICKED TO SEND, before anything has left their computer: which of
 * it can go, and what to say of the rest. The server asks all of it again
 * (`startPortalUpload`); asked here first, nobody waits for a film to arrive only
 * to hear that it was too large.
 */

/** One of the files in the list. */
export type FileToSend = {
  /** The same file, picked twice, is one file. */
  readonly key: string;
  readonly file: File;
  /** Where its bytes wait, once they are there: it is not sent up again at the next press. */
  readonly id: string | null;
};

/** Why a file cannot go. */
export type WhyNot = "kind" | "size" | "empty" | "name";

export type Refused = { readonly name: string; readonly why: WhyNot };

/** What a pick made of the list: what is in it now, what was refused and named, and how many were one too many. */
export type Picked = {
  readonly list: readonly FileToSend[];
  readonly refused: readonly Refused[];
  readonly leftOut: number;
};

const keyOf = (file: File): string => JSON.stringify([file.name, file.size, file.lastModified]);

function whyNot(file: File): WhyNot | null {
  if (file.size === 0) return "empty";
  try {
    validateUpload({ name: file.name, contentType: file.type, sizeBytes: file.size });
    return null;
  } catch (e) {
    if (!(e instanceof UploadRejectedError)) throw e;
    // A folder dropped on the page comes as a file without an ending: "kind", whose
    // advice (put it in a zip file) is right for it too.
    return e.code === "SIZE_INVALID" ? "size" : e.code === "NAME_INVALID" ? "name" : "kind";
  }
}

/** The list with these added, in the order they were picked. */
export function pick(list: readonly FileToSend[], files: readonly File[]): Picked {
  const next = [...list];
  const refused: Refused[] = [];
  let leftOut = 0;
  for (const file of files) {
    const key = keyOf(file);
    if (next.some((f) => f.key === key)) continue;
    const why = whyNot(file);
    if (why !== null) refused.push({ name: file.name, why });
    else if (next.length >= FILES_AT_ONCE) leftOut += 1;
    else next.push({ key, file, id: null });
  }
  return { list: next, refused, leftOut };
}

/** How much of all of it has gone, 0 to 1, by weight: ten small pictures and a film are not eleven equal steps. */
export function shareSent(list: readonly FileToSend[], going: { readonly key: string; readonly share: number } | null): number {
  const total = list.reduce((sum, f) => sum + f.file.size, 0);
  if (total === 0) return 0;
  const sent = list.reduce(
    (sum, f) => sum + (f.id !== null ? f.file.size : f.key === going?.key ? f.file.size * going.share : 0),
    0,
  );
  return Math.min(1, sent / total);
}

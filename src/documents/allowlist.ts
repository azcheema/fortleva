import { isInvisible } from "@/lib/single-line-name";
import { normalized } from "@/lib/unicode";

/**
 * THE KINDS OF FILE THE PRODUCT TAKES (SECURITY.md §5, T2), from a member and from
 * a client alike: extension AND MIME must both be known and agree. A page, a script
 * or a program (html/js/exe/…) is never accepted.
 *
 * What an agency and its clients send each other (slice 153, C119 (b)): a phone's
 * photos and films, a designer's originals, the fonts of a brand. AN SVG IS AMONG
 * THEM, though it can carry a script, because nothing here is ever SHOWN: every
 * file is handed out as a download from the storage's own address
 * (`allowlist.test.ts` holds each way out to that). Showing one inside the app
 * needs its own security pass first.
 *
 * Pure: the browser asks the same list before it sends anything.
 */

const TEXT_ALIASES = ["text/plain"];

/**
 * extension → accepted MIME types (first = canonical). A browser asks the computer
 * for the type of what it does not know itself, and computers disagree: the others
 * are what they say.
 */
export const ALLOWED_TYPES: Readonly<Record<string, readonly string[]>> = {
  // images
  png: ["image/png"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  avif: ["image/avif"],
  heic: ["image/heic", "image/heif"],
  heif: ["image/heif", "image/heic"],
  tif: ["image/tiff"],
  tiff: ["image/tiff"],
  svg: ["image/svg+xml"],
  // a designer's originals
  psd: ["image/vnd.adobe.photoshop", "image/x-photoshop", "image/psd", "application/x-photoshop", "application/photoshop"],
  ai: ["application/postscript", "application/pdf", "application/illustrator", "application/vnd.adobe.illustrator"],
  eps: ["application/postscript", "application/eps", "application/x-eps", "image/eps", "image/x-eps"],
  // films and sound
  mp4: ["video/mp4"],
  mov: ["video/quicktime"],
  webm: ["video/webm"],
  mp3: ["audio/mpeg", "audio/mp3"],
  m4a: ["audio/mp4", "audio/m4a", "audio/x-m4a"],
  wav: ["audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave"],
  // fonts
  ttf: ["font/ttf", "font/sfnt", "application/x-font-ttf", "application/x-font-truetype", "application/font-sfnt"],
  otf: ["font/otf", "font/sfnt", "application/x-font-otf", "application/x-font-opentype", "application/vnd.ms-opentype"],
  woff: ["font/woff", "application/font-woff", "application/x-font-woff"],
  woff2: ["font/woff2", "application/font-woff2", "application/x-font-woff2"],
  // documents
  pdf: ["application/pdf"],
  doc: ["application/msword"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  rtf: ["application/rtf", "text/rtf", "text/richtext", "application/msword"],
  xls: ["application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ppt: ["application/vnd.ms-powerpoint"],
  pptx: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  odt: ["application/vnd.oasis.opendocument.text"],
  ods: ["application/vnd.oasis.opendocument.spreadsheet"],
  odp: ["application/vnd.oasis.opendocument.presentation"],
  pages: ["application/vnd.apple.pages", "application/x-iwork-pages-sffpages"],
  numbers: ["application/vnd.apple.numbers", "application/x-iwork-numbers-sffnumbers"],
  key: ["application/vnd.apple.keynote", "application/x-iwork-keynote-sffkey"],
  // text / data
  txt: ["text/plain"],
  csv: ["text/csv", ...TEXT_ALIASES, "application/vnd.ms-excel"],
  md: ["text/markdown", ...TEXT_ALIASES],
  json: ["application/json", ...TEXT_ALIASES],
  // archives
  zip: ["application/zip", "application/x-zip-compressed"],
  rar: ["application/vnd.rar", "application/x-rar-compressed", "application/x-rar", "application/x-compressed"],
  "7z": ["application/x-7z-compressed", "application/x-compressed"],
};

/** Hard per-file cap for a single presigned PUT (multipart is v2). */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** How many files go in one sending from the client portal. More belong in one zip file. */
export const FILES_AT_ONCE = 20;

export class UploadRejectedError extends Error {
  constructor(
    readonly code: "TYPE_NOT_ALLOWED" | "SIZE_INVALID" | "NAME_INVALID",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "UploadRejectedError";
  }
}

const NAME_MAX = 255;

/** Control characters, and halves of a sign that Postgres and a download's address cannot hold. */
const UNSEEN = /[\p{Cc}\p{Cs}]/gu;

/**
 * A FILE'S NAME AS IT IS KEPT: composed, so an "å" that a Mac wrote as two signs
 * is found by searching for one; and without what cannot be seen, which a phone
 * puts there by itself (WhatsApp begins its names with one) and which can turn a
 * name round, so that a program reads as a picture. Taken away and never refused:
 * nobody can see what the refusal would be about.
 */
const keptName = (raw: string): string =>
  Array.from(normalized(raw.replace(UNSEEN, ""), "NFC"))
    .filter((sign) => !isInvisible(sign.codePointAt(0)!))
    .join("")
    .trim();

const extensionOf = (name: string): string => {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : "";
};

/**
 * WHAT A FILE IS CALLED ONCE A NEW VERSION OF IT HAS COME: as before, with the new
 * one's ending. "Offer.docx" whose newest version is a PDF would otherwise be handed
 * out under an ending no program opens it by. A name without an ending that we know
 * is what somebody chose to call it, and stays.
 */
export function nameForVersion(name: string, incoming: string): string {
  const was = extensionOf(name);
  const now = extensionOf(incoming);
  if (was === now || !Object.hasOwn(ALLOWED_TYPES, was) || !Object.hasOwn(ALLOWED_TYPES, now)) return name;
  return `${name.slice(0, -was.length)}${now}`;
}

/**
 * Validate a proposed upload and return the CANONICAL content type to
 * store and sign — never the client's string verbatim — and the name to keep.
 */
export function validateUpload(input: {
  name: string;
  contentType: string;
  sizeBytes: number;
}): { name: string; contentType: string; extension: string } {
  // Four signs may become one, never more: what is longer than this is no name.
  const name = input.name.length > 4 * NAME_MAX ? "" : keptName(input.name);
  if (!name || name.length > NAME_MAX || name.includes("/")) {
    throw new UploadRejectedError(
      "NAME_INVALID",
      "file name is empty, too long or contains path characters",
    );
  }
  const ext = extensionOf(name);
  const accepted = Object.hasOwn(ALLOWED_TYPES, ext) ? ALLOWED_TYPES[ext] : undefined;
  if (!ext || !accepted) {
    throw new UploadRejectedError("TYPE_NOT_ALLOWED", `.${ext || "?"} files are not accepted`);
  }
  const mime = input.contentType.split(";")[0]!.trim().toLowerCase();
  // Browsers send an empty or generic type for many files — accept and
  // stamp the canonical type for the extension.
  const generic = mime === "" || mime === "application/octet-stream";
  if (!generic && !accepted.includes(mime)) {
    throw new UploadRejectedError("TYPE_NOT_ALLOWED", `${mime} does not match .${ext}`);
  }
  if (
    !Number.isInteger(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > MAX_UPLOAD_BYTES
  ) {
    throw new UploadRejectedError("SIZE_INVALID", `size must be 1..${MAX_UPLOAD_BYTES} bytes`);
  }
  return { name, contentType: accepted[0]!, extension: ext };
}

import { sameContent } from "@/lib/same-content";

import { MEMBER_ID, MENTION_NODE } from "./mention-node";
import { boundedSpan, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from "./table-bounds";

/**
 * WHAT THE SERVER STORES OF A DOCUMENT, attribute by attribute: the
 * allow-list the normaliser rebuilds every document from. In a module without
 * Tiptap because the browser reads it too, to know its own text again.
 */
export type JsonNode = {
  type?: unknown;
  content?: unknown;
  marks?: unknown;
  attrs?: unknown;
  text?: unknown;
};

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const LANGUAGE = /^[a-z0-9+#-]{0,20}$/;
const LIST_TYPES = new Set(["a", "A", "i", "I", "1"]);

/** http(s) and mailto only — `javascript:`, `data:` and a relative href are dropped with the mark. */
function safeHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!LINK_SCHEMES.has(url.protocol)) return null;
  // `https://www.the-bank.example@evil.test/` is a link to evil.test that
  // a person reads as their bank. Nothing this product does needs
  // credentials in a URL, and a description can be CLIENT_VISIBLE — so
  // the spoof would be aimed at the tenant's own customer.
  if (url.username !== "" || url.password !== "") return null;
  return url.href;
}

const int = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

/** Every attribute this product stores, by node type. Anything else is dropped. */
const NODE_ATTRS: Record<string, (attrs: Record<string, unknown>) => Record<string, unknown>> = {
  heading: (a) => ({ level: int(a["level"], 1, 3, 1) }),
  codeBlock: (a) => ({
    language: typeof a["language"] === "string" && LANGUAGE.test(a["language"]) ? a["language"] : null,
  }),
  orderedList: (a) => ({
    start: int(a["start"], 1, 10_000, 1),
    type: typeof a["type"] === "string" && LIST_TYPES.has(a["type"]) ? a["type"] : null,
  }),
  // A STRING "false" is truthy in JavaScript and would have counted as done.
  taskItem: (a) => ({ checked: a["checked"] === true }),
  // Slice 132 (C109): a cell keeps its span — a merged cell arrives only by
  // paste — bounded, and NEVER `colwidth` (no widths: a stored width is a
  // layout decision a client's screen would inherit). `table` and
  // `tableRow` have no attributes of their own to keep.
  tableCell: (a) => ({ colspan: boundedSpan(a["colspan"], TABLE_MAX_COLUMNS), rowspan: boundedSpan(a["rowspan"], TABLE_MAX_ROWS) }),
  tableHeader: (a) => ({ colspan: boundedSpan(a["colspan"], TABLE_MAX_COLUMNS), rowspan: boundedSpan(a["rowspan"], TABLE_MAX_ROWS) }),
  // The member id and NOTHING else — a `label` (Tiptap's own mention
  // stores one) is a name, and a name in a body is how one reaches a
  // client (extensions.ts). A malformed id is dropped here, and the
  // normaliser refuses the mention it leaves without one.
  [MENTION_NODE]: (a) => (typeof a["id"] === "string" && MEMBER_ID.test(a["id"]) ? { id: a["id"] } : {}),
};

/** Mark attributes. A mark whose builder returns null is dropped; its text stays. */
const MARK_ATTRS: Record<string, (attrs: Record<string, unknown>) => Record<string, unknown> | null> = {
  // href only: `target`, `rel`, `class` and `title` are render decisions,
  // not stored ones — a stored `class` restyles the page for everyone who
  // opens the task, and a stored `title` hides text in a tooltip.
  link: (a) => {
    const href = safeHref(a["href"]);
    return href === null ? null : { href };
  },
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** One node, and all below it, with what the allow-list keeps. It checks nothing else: `normalizeRichText` does. */
export function asStored(node: JsonNode): JsonNode {
  const type = String(node.type ?? "");
  const out: JsonNode = { type };
  if (typeof node.text === "string") out.text = node.text;

  const attrs = NODE_ATTRS[type]?.(asRecord(node.attrs));
  if (attrs && Object.keys(attrs).length > 0) out.attrs = attrs;

  if (Array.isArray(node.marks)) {
    const marks = node.marks
      .map((raw) => {
        const mark = raw as JsonNode;
        const markType = String(mark.type ?? "");
        if (!(markType in MARK_ATTRS)) return { type: markType }; // bold, italic, strike, code, underline
        const kept = MARK_ATTRS[markType]!(asRecord(mark.attrs));
        return kept === null ? null : { type: markType, attrs: kept };
      })
      .filter((m): m is { type: string; attrs?: Record<string, unknown> } => m !== null);
    if (marks.length > 0) out.marks = marks;
  }

  if (Array.isArray(node.content)) out.content = node.content.map((child) => asStored(child as JsonNode));
  return out;
}

/** A document as the server would store it, without the empty lines at its end: the editor adds one by itself. */
function comparable(doc: unknown): JsonNode | null {
  const { type, content } = asStored(asRecord(doc));
  const blocks: JsonNode[] = Array.isArray(content) ? [...content] : [];
  while (blocks.length > 0 && blocks[blocks.length - 1]!.type === "paragraph" && !blocks[blocks.length - 1]!.content) blocks.pop();
  return blocks.length === 0 ? null : { type, content: blocks };
}

/**
 * Whether a text somebody typed is the one that is stored. Never compared as
 * it stands: a pasted address has grown a slash on its way, and has lost its
 * `target`.
 */
export const isStoredText = (typed: unknown, stored: unknown): boolean => sameContent(comparable(typed), comparable(stored));

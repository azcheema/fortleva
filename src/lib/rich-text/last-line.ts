import type { JsonNode } from "./stored";

/**
 * A document as an editor will hold it. Behind a last block that is not a
 * paragraph — a list, a quote, a table — Tiptap puts an empty one, so there is
 * always a line to go on writing on. It does so on the editor's first
 * transaction, which a click into the text already is, and says so as a
 * change: a text nobody touched would count as typed in, and be kept as
 * unsaved. Put there beforehand, a click changes nothing.
 */
export function withLastLine(doc: unknown): object | undefined {
  if (typeof doc !== "object" || doc === null) return undefined;
  const { content } = doc as JsonNode;
  const last = Array.isArray(content) ? (content[content.length - 1] as JsonNode | undefined) : undefined;
  return last === undefined || last.type === "paragraph" ? doc : { ...doc, content: [...(content as unknown[]), { type: "paragraph" }] };
}

import type { Node as PMNode } from "@tiptap/pm/model";
import { Selection, type Transaction } from "@tiptap/pm/state";

/**
 * A comment went through while more was being typed under it: takes what was
 * posted out of the box, so the rest is not sent with it a second time.
 *
 * Only when the text still STARTS with what was posted, to the letter. Words
 * changed further up leave everything where it is, for whoever is typing to
 * sort out: this deletes nothing it is not sure of. Answers whether it did.
 */
export function withoutPosted(tr: Transaction, posted: PMNode): boolean {
  const end = endOf(tr.doc, posted) ?? endOf(tr.doc, withoutLastLine(posted));
  if (end === null) return false;
  tr.delete(0, end);
  return true;
}

/** Whether a text still starts with what was sent of it. */
export const beginsWith = (doc: PMNode, sent: PMNode): boolean =>
  endOf(doc, sent) !== null || endOf(doc, withoutLastLine(sent)) !== null;

/** Where `start` ends in `doc`, which begins with it; null when it does not. */
function endOf(doc: PMNode, start: PMNode): number | null {
  let end = Selection.atEnd(start).to;
  if (end > doc.content.size || !doc.cut(0, end).eq(start)) return null;
  // Past the end of every block posted whole, or an empty one would be left.
  for (let $end = doc.resolve(end); $end.depth > 0 && $end.parentOffset === $end.parent.content.size; ) {
    end = $end.after();
    $end = doc.resolve(end);
  }
  return end;
}

/**
 * The empty line at the end is the editor's own (`withLastLine`): somebody who
 * goes on in the list, or the quote, above it moves it down.
 */
function withoutLastLine(doc: PMNode): PMNode {
  const last = doc.lastChild;
  return last && doc.childCount > 1 && last.type.name === "paragraph" && last.content.size === 0
    ? doc.cut(0, doc.content.size - last.nodeSize)
    : doc;
}

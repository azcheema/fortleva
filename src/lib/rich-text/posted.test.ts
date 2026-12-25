import { getSchema } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";

import { commentExtensions } from "./extensions";
import { withoutPosted } from "./posted";

const schema = getSchema(commentExtensions());
type Json = { type: string; content?: Json[]; [key: string]: unknown };
const text = (value: string): Json => ({ type: "text", text: value });
const para = (...content: Json[]): Json => (content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" });
const bullets = (...items: string[]): Json => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [para(text(item))] })),
});
const mention: Json = { type: "mention", attrs: { id: "0199d3a4-0000-7000-8000-000000000001" } };
const doc = (...content: Json[]) => PMNode.fromJSON(schema, { type: "doc", content });

/** What is left in the box, or null when it was left alone. */
const left = (posted: PMNode, now: PMNode): unknown => {
  const { tr } = EditorState.create({ doc: now });
  if (!withoutPosted(tr, posted)) {
    expect(tr.docChanged).toBe(false);
    return null;
  }
  tr.doc.check();
  return tr.doc.toJSON().content;
};
const plain = (...content: Json[]) => doc(...content).toJSON().content;

describe("withoutPosted — a comment was posted while more was typed under it", () => {
  it("leaves the words typed on the same line, and a new line or a new list item, without what was posted", () => {
    const posted = doc(para(text("Ask the printer")));
    expect(left(posted, doc(para(text("Ask the printer today"))))).toEqual(plain(para(text(" today"))));
    expect(left(posted, doc(para(text("Ask the printer")), para(text("And the binder"))))).toEqual(
      plain(para(text("And the binder"))),
    );
    expect(left(doc(bullets("Paper")), doc(bullets("Paper", "Ink")))).toEqual(plain(bullets("Ink")));
    expect(left(doc(para(text("Two things:")), bullets("Paper")), doc(para(text("Two things:")), bullets("Paper", "Ink")))).toEqual(
      plain(bullets("Ink")),
    );
  });

  it("nor what the editor's own last line stands under: a list, a quote or a block of code that is gone on with", () => {
    const quote = (...content: Json[]): Json => ({ type: "blockquote", content });
    const code = (value: string): Json => ({ type: "codeBlock", content: [text(value)] });
    expect(left(doc(bullets("Paper"), para()), doc(bullets("Paper", "Ink"), para()))).toEqual(plain(bullets("Ink"), para()));
    expect(left(doc(bullets("Paper"), para()), doc(bullets("Paper and pens"), para()))).toEqual(plain(bullets(" and pens"), para()));
    expect(left(doc(quote(para(text("said"))), para()), doc(quote(para(text("said")), para(text("and meant"))), para()))).toEqual(
      plain(quote(para(text("and meant"))), para()),
    );
    expect(left(doc(code("a = 1"), para()), doc(code("a = 1\nb = 2"), para()))).toEqual(plain(code("\nb = 2"), para()));
    // Gone on with on that line itself, and on the one after it.
    expect(left(doc(bullets("Paper"), para()), doc(bullets("Paper"), para(text("Thanks"))))).toEqual(plain(para(text("Thanks"))));
    expect(left(doc(bullets("Paper"), para()), doc(bullets("Paper"), para(), para(text("Thanks"))))).toEqual(plain(para(text("Thanks"))));
  });

  it("knows a posted text that ends with somebody's name", () => {
    const posted = doc(para(text("Look, "), mention));
    expect(left(posted, doc(para(text("Look, "), mention, text(" and call back"))))).toEqual(plain(para(text(" and call back"))));
  });

  it("takes nothing when the posted words were changed meanwhile, or put after others", () => {
    const posted = doc(para(text("Ask the printer")));
    expect(left(posted, doc(para(text("Ask the binder"))))).toBeNull();
    expect(left(posted, doc(para(text("Please. Ask the printer"))))).toBeNull();
    expect(left(posted, doc(para(text("Ask"))))).toBeNull();
    expect(left(posted, doc(para()))).toBeNull();
    // The same words, bold now: not what was posted.
    const bold: Json = { ...text("Ask the printer"), marks: [{ type: "bold" }] };
    expect(left(posted, doc(para(bold, text(" today"))))).toBeNull();
  });
});

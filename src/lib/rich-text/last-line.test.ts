import { getSchema, type AnyExtension } from "@tiptap/core";
import { TrailingNode } from "@tiptap/extensions";
import { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, type Plugin } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";

import { commentExtensions, contractExtensions, descriptionExtensions } from "./extensions";
import { withLastLine } from "./last-line";

const para = (value?: string) => (value ? { type: "paragraph", content: [{ type: "text", text: value }] } : { type: "paragraph" });
const list = { type: "bulletList", content: [{ type: "listItem", content: [para("Paper")] }] };

/** What a first click into the text does to it: Tiptap's own plugin, on a transaction that changes nothing. */
const clicked = (extensions: AnyExtension[], value: object): unknown => {
  const schema = getSchema(extensions);
  const plugins = TrailingNode.config.addProseMirrorPlugins!.call({
    name: "trailingNode",
    options: { node: undefined, notAfter: [] },
    editor: { schema },
  } as never) as Plugin[];
  const state = EditorState.create({ doc: PMNode.fromJSON(schema, value as never), plugins });
  return state.apply(state.tr).doc.toJSON();
};

describe("withLastLine", () => {
  it.each([
    ["a description", descriptionExtensions(), list],
    ["a comment", commentExtensions(), { type: "blockquote", content: [para("said")] }],
    ["a contract", contractExtensions(), { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "1." }] }],
  ])("%s that ends in something else than a line of text is not changed by a click any more", (_, extensions, last) => {
    const stored = { type: "doc", content: [para("Before"), last] };
    expect(clicked(extensions, stored)).not.toEqual(stored);
    const inEditor = withLastLine(stored)!;
    expect(clicked(extensions, inEditor)).toEqual(inEditor);
  });

  it("leaves alone a text that ends in one, an empty document and nothing at all", () => {
    const plain = { type: "doc", content: [list, para("After")] };
    expect(withLastLine(plain)).toBe(plain);
    const empty = { type: "doc" };
    expect(withLastLine(empty)).toBe(empty);
    expect(withLastLine(null)).toBeUndefined();
  });
});

import { getSchema } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import { expect, it } from "vitest";

import { commentExtensions, descriptionExtensions } from "./extensions";
import { normalizeComment, normalizeDescription } from "./normalize";
import { isStoredText, type JsonNode } from "./stored";

const doc = (...content: JsonNode[]): JsonNode => ({ type: "doc", content });
const para = (...content: JsonNode[]): JsonNode => (content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" });
const text = (value: string, marks?: JsonNode[]): JsonNode => ({ type: "text", text: value, ...(marks ? { marks } : {}) });

/** What an editor hands out: every attribute the schema declares, defaults included. */
const typed = (extensions: ReturnType<typeof descriptionExtensions | typeof commentExtensions>, value: JsonNode): JsonNode =>
  JSON.parse(JSON.stringify(PMNode.fromJSON(getSchema(extensions), value as never).toJSON())) as JsonNode;

it("knows a text again after the server has stored it its own way", () => {
  const link = { type: "link", attrs: { href: "https://example.com", target: "_blank", class: "x", title: "y" } };
  const words = doc(
    { type: "heading", attrs: { level: 2 }, content: [text("Plan")] },
    para(text("See "), text("the brief", [link])),
    { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [para(text("Paper"))] }] },
    { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [para(text("Ink"))] }] },
  );
  const inEditor = typed(descriptionExtensions(), words);
  const stored = normalizeDescription(inEditor).doc;
  expect(JSON.stringify(stored)).toContain("https://example.com/");
  expect(isStoredText(inEditor, stored)).toBe(true);

  const remark = typed(commentExtensions(), doc(para(text("the brief", [link]))));
  expect(isStoredText(remark, normalizeComment(remark).doc)).toBe(true);
});

it("does not mind the empty lines at the end, and minds everything else", () => {
  const list = { type: "bulletList", content: [{ type: "listItem", content: [para(text("Paper"))] }] };
  expect(isStoredText(doc(list, para()), doc(list))).toBe(true);
  expect(isStoredText(doc(para(), para()), null)).toBe(true);
  expect(isStoredText(null, null)).toBe(true);
  expect(isStoredText(doc(para(), list), doc(list))).toBe(false);
  expect(isStoredText(doc(para(text("Paper"))), doc(para(text("Paper", [{ type: "bold" }]))))).toBe(false);
  expect(isStoredText(doc(para(text("Paper"))), null)).toBe(false);
});

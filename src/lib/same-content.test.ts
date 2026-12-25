import { expect, it } from "vitest";

import { sameContent } from "./same-content";

it("knows a document the database gave back with its keys in another order, and nothing else", () => {
  const typed = { type: "doc", content: [{ type: "text", text: "hi", marks: [{ type: "bold" }] }] };
  expect(sameContent(typed, { content: [{ marks: [{ type: "bold" }], text: "hi", type: "text" }], type: "doc" })).toBe(true);
  expect(sameContent(typed, { ...typed, content: [] })).toBe(false);
  expect(sameContent([1, 2], [2, 1])).toBe(false);
  expect(sameContent(null, undefined)).toBe(false);
});

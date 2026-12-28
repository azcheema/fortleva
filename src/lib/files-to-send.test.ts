import { describe, expect, it } from "vitest";

import { FILES_AT_ONCE, MAX_UPLOAD_BYTES } from "@/documents/allowlist";

import { pick, shareSent, type FileToSend } from "./files-to-send";

/** As large as it says, without a byte of it. */
const file = (name: string, size = 10, type = "", lastModified = 1): File =>
  ({ name, size, type, lastModified }) as unknown as File;

const names = (list: readonly FileToSend[]) => list.map((f) => f.file.name);

describe("what somebody picked to send", () => {
  it("is added to the list in the order it was picked, a second pick after the first", () => {
    const first = pick([], [file("logo.svg", 10, "image/svg+xml"), file("texts.docx")]);
    expect(first).toMatchObject({ refused: [], leftOut: 0 });
    const second = pick(first.list, [file("tour.mov", 500, "video/quicktime")]);
    expect(names(second.list)).toEqual(["logo.svg", "texts.docx", "tour.mov"]);
    expect(second.list.every((f) => f.id === null)).toBe(true);
  });

  it("holds a file once, and two of the same name side by side: a phone calls every photo image.jpg", () => {
    const { list } = pick([], [file("image.jpg", 10), file("image.jpg", 10), file("image.jpg", 11), file("image.jpg", 10, "", 2)]);
    expect(list.map((f) => [f.file.size, f.file.lastModified])).toEqual([[10, 1], [11, 1], [10, 2]]);
    // One that has already gone up is not taken for a new one.
    const gone = list.map((f) => ({ ...f, id: "there" }));
    expect(pick(gone, [file("image.jpg", 10)]).list).toEqual(gone);
  });

  it("names what cannot go, with the reason, and takes the rest", () => {
    const { list, refused } = pick([], [
      file("setup.exe"),
      // A folder dropped on the page.
      file("Photos", 4096),
      file("nothing.pdf", 0),
      file("film.mp4", MAX_UPLOAD_BYTES + 1, "video/mp4"),
      file("invoice.pdf", 10, "text/html"),
      file(`${"a".repeat(300)}.pdf`),
      file("fine.pdf", MAX_UPLOAD_BYTES, "application/pdf"),
    ]);
    expect(names(list)).toEqual(["fine.pdf"]);
    expect(refused.map((r) => r.why)).toEqual(["kind", "kind", "empty", "size", "kind", "name"]);
    expect(refused[0]).toEqual({ name: "setup.exe", why: "kind" });
  });

  it("takes as many as go in one sending and counts the others", () => {
    const many = Array.from({ length: FILES_AT_ONCE + 5 }, (_, i) => file(`${i}.jpg`));
    const first = pick([], many.slice(0, FILES_AT_ONCE - 1));
    const second = pick(first.list, many.slice(FILES_AT_ONCE - 1));
    expect(second.list).toHaveLength(FILES_AT_ONCE);
    expect(second.leftOut).toBe(5);
    expect(names(second.list).at(-1)).toBe(`${FILES_AT_ONCE - 1}.jpg`);
  });
});

describe("how much of it has gone", () => {
  const list: FileToSend[] = [
    { key: "a", file: file("a.jpg", 100), id: "there" },
    { key: "b", file: file("b.mp4", 900), id: null },
  ];

  it("is measured in bytes, not in files", () => {
    expect(shareSent(list, null)).toBeCloseTo(0.1);
    expect(shareSent(list, { key: "b", share: 0.5 })).toBeCloseTo(0.55);
    expect(shareSent(list, { key: "b", share: 1 })).toBe(1);
  });

  it("is never more than all of it, and nothing of nothing", () => {
    expect(shareSent(list, { key: "b", share: 1.2 })).toBe(1);
    expect(shareSent([], null)).toBe(0);
  });
});

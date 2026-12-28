import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, nameForVersion, UploadRejectedError, validateUpload } from "./allowlist";

describe("upload allowlist (SECURITY.md §5)", () => {
  it("accepts documents, images, text and zip with their canonical type", () => {
    expect(validateUpload({ name: "a.pdf", contentType: "application/pdf", sizeBytes: 10 }))
      .toEqual({ name: "a.pdf", contentType: "application/pdf", extension: "pdf" });
    expect(validateUpload({ name: "Photo.JPG", contentType: "image/jpeg", sizeBytes: 10 }).contentType)
      .toBe("image/jpeg");
    expect(validateUpload({ name: "data.csv", contentType: "text/plain", sizeBytes: 10 }).contentType)
      .toBe("text/csv");
    expect(validateUpload({ name: "x.zip", contentType: "application/x-zip-compressed", sizeBytes: 1 }).contentType)
      .toBe("application/zip");
  });

  it("stamps the canonical type when the browser sends none / octet-stream", () => {
    expect(validateUpload({ name: "notes.md", contentType: "", sizeBytes: 1 }).contentType).toBe("text/markdown");
    expect(
      validateUpload({ name: "deck.pptx", contentType: "application/octet-stream", sizeBytes: 1 }).contentType,
    ).toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
  });

  it("accepts what a client sends an agency: a phone's photos, a logo's originals, a film, a brand's fonts", () => {
    const said = {
      "IMG_1.HEIC": ["image/heic", "image/heic"],
      "logo.svg": ["image/svg+xml", "image/svg+xml"],
      "logo.ai": ["application/pdf", "application/postscript"],
      "logo.eps": ["application/postscript", "application/postscript"],
      "poster.psd": ["", "image/vnd.adobe.photoshop"],
      "tour.mov": ["video/quicktime", "video/quicktime"],
      "Brand.otf": ["application/x-font-opentype", "font/otf"],
      "pictures.rar": ["application/x-compressed", "application/vnd.rar"],
      "pictures.7z": ["application/x-compressed", "application/x-7z-compressed"],
      "texts.pages": ["", "application/vnd.apple.pages"],
    } as const;
    for (const [name, [contentType, kept]] of Object.entries(said)) {
      expect(validateUpload({ name, contentType, sizeBytes: 1 }).contentType, name).toBe(kept);
    }
  });

  it("never accepts a page, a script or a program", () => {
    for (const name of [
      "index.html", "a.htm", "a.xhtml", "a.xml", "a.mht", "x.js", "x.mjs", "a.hta", "b.sh", "b.bat", "b.ps1", "b.vbs",
      "c.php", "run.exe", "run.msi", "run.scr", "run.jar", "run.apk", "run.dmg", "run.lnk", "macro.docm", "macro.xlsm",
      "noext", ".pdf", "photo.jpg.exe", "a.constructor", "a.__proto__",
    ]) {
      expect(() => validateUpload({ name, contentType: "application/octet-stream", sizeBytes: 1 })).toThrow(
        UploadRejectedError,
      );
    }
    expect(Object.keys(ALLOWED_TYPES)).not.toContain("html");
    for (const [ext, types] of Object.entries(ALLOWED_TYPES)) {
      for (const type of types) expect(type, ext).not.toMatch(/html|javascript|(?<!svg\+)xml$|x-msdownload|x-sh/);
    }
  });

  /** What an SVG may carry is a reason never to SHOW a file, so each way out of the storage says "download". */
  it("every address the storage hands out is a download", () => {
    const src = join(process.cwd(), "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.tsx?$/.test(f) && !/\.(db)?test\.tsx?$/.test(f) && !f.startsWith("generated"),
    );
    const calls = files.flatMap((f) => readFileSync(join(src, f), "utf8").split("getStorage().presignGet(").slice(1));
    expect(calls.length).toBeGreaterThanOrEqual(6);
    for (const call of calls) {
      expect(call.slice(0, 300)).toMatch(/responseContentDisposition: attachmentDisposition\(/);
    }
    // …and nobody asks for one in another way.
    const askers = files.filter((f) => readFileSync(join(src, f), "utf8").includes(".presignGet("));
    expect(askers).toHaveLength(calls.length);
  });

  it("keeps a name whole: composed, and without what cannot be seen", () => {
    const kept = (name: string) => validateUpload({ name, contentType: "", sizeBytes: 1 }).name;
    const sign = String.fromCodePoint;
    // A Mac writes "å" as a letter and a ring.
    expect(kept(`Ha${sign(0x30a)}ll.pdf`)).toBe(`H${sign(0xe5)}ll.pdf`);
    // WhatsApp begins its names with a mark nobody sees.
    expect(kept(`${sign(0x200e)}WhatsApp Image.jpeg`)).toBe("WhatsApp Image.jpeg");
    expect(kept(`a${sign(0)}b${sign(9)}c${sign(0x85)}.pdf`)).toBe("abc.pdf");
    expect(kept(`a${sign(0xd800)}b.pdf`)).toBe("ab.pdf");
    // An emoji of several parts stays one.
    const person = [0x1f9d1, 0x200d, 0x1f4bb].map((c) => sign(c)).join("");
    expect(kept(`${person}.png`)).toBe(`${person}.png`);
    // Read as it is kept: a name turned round is a program all the same.
    expect(() => kept(`invoice${sign(0x202e)}fdp.exe`)).toThrow(/TYPE_NOT_ALLOWED/);
    expect(() => kept(sign(0x200b))).toThrow(/NAME_INVALID/);
    expect(() => kept(`${"a".repeat(252)}.pdf`)).toThrow(/NAME_INVALID/);
    expect(kept(`${"a".repeat(251)}.pdf`)).toHaveLength(255);
  });

  it("rejects a MIME that disagrees with the extension", () => {
    expect(() => validateUpload({ name: "a.pdf", contentType: "text/html", sizeBytes: 1 })).toThrow(
      /does not match/,
    );
  });

  it("rejects empty, oversized and path-like names", () => {
    expect(() => validateUpload({ name: "a.pdf", contentType: "application/pdf", sizeBytes: 0 })).toThrow(
      /SIZE_INVALID/,
    );
    expect(() =>
      validateUpload({ name: "a.pdf", contentType: "application/pdf", sizeBytes: MAX_UPLOAD_BYTES + 1 }),
    ).toThrow(/SIZE_INVALID/);
    expect(() => validateUpload({ name: "../a.pdf", contentType: "application/pdf", sizeBytes: 1 })).toThrow(
      /NAME_INVALID/,
    );
  });

  it("a new version keeps the file's name, with the ending of what it is now", () => {
    expect(nameForVersion("Offert.docx", "offert final 2.pdf")).toBe("Offert.pdf");
    expect(nameForVersion("Offert.v2.DOCX", "x.PDF")).toBe("Offert.v2.pdf");
    // The same kind, whatever the new one is called.
    expect(nameForVersion("Offert.pdf", "x.PDF")).toBe("Offert.pdf");
    // An ending that is no kind of ours is part of the name.
    expect(nameForVersion("Skiss 1.4", "skiss.png")).toBe("Skiss 1.4");
    expect(nameForVersion("Månadsrapport", "rapport.pdf")).toBe("Månadsrapport");
    // Nor is a word every object knows.
    expect(nameForVersion("notes.constructor", "x.pdf")).toBe("notes.constructor");
  });
});

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse, sep } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { eachOf, lockedPathOf, lookAtFolder, readAbout, renamed, sizeOf } from "./backup-files";
import { ABOUT_FILE } from "./backup-format";

/** WHERE A BACKUP MAY LIE (C118): in a folder of its own on the operator's disk, and never inside the project, which is public. */
let root: string;
const folder = async (name: string, files: readonly string[] = []) => {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  for (const file of files) await writeFile(join(path, file), "x");
  return path;
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "fortleva-folder-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe("the folder for backups", () => {
  it("is ours when it has a backup's own file in it, and new when it is empty but for what the system puts there", async () => {
    const project = await folder("project");
    expect(await lookAtFolder(await folder("ours", [ABOUT_FILE, "READ ME FIRST.txt"]), project)).toMatchObject({ kind: "ours" });
    expect(await lookAtFolder(await folder("empty"), project)).toEqual({ kind: "new", path: join(root, "empty") });
    expect(await lookAtFolder(await folder("disk", ["desktop.ini", "Thumbs.db"]), project)).toMatchObject({ kind: "new" });
  });

  it("is refused where a backup has no business, in words that say what to do instead", async () => {
    const project = await folder("project");
    const inside = await folder("project/backups");
    await writeFile(join(root, "a-file"), "x");
    const why = async (path: string) => {
      const place = await lookAtFolder(path, project);
      return place.kind === "refused" ? place.why : place.kind;
    };
    expect(await why(parse(root).root)).toMatch(/a folder of their own/);
    expect(await why(project)).toMatch(/inside Fortleva's own folder/);
    expect(await why(inside)).toMatch(/inside Fortleva's own folder/);
    // Never "make it": Windows gives a disk another letter, and a new folder on the wrong disk is a second backup with a second key.
    expect(await why(join(root, "not-there"))).toMatch(/there is no folder .*plugged in.*another letter.*Only for the very first/);
    expect(await why(join(root, "a-file"))).toMatch(/is a file, not a folder/);
    expect(await why(await folder("photos", ["summer.jpg", "winter.jpg"]))).toMatch(/other things in .*\(2\)/);
  });

  it("beside the project is not inside it", async () => {
    const project = await folder("fortleva");
    expect(await lookAtFolder(await folder("fortleva-backups"), project)).toMatchObject({ kind: "new" });
    expect(await lookAtFolder(await folder("..backups"), project)).toMatchObject({ kind: "new" });
  });
});

describe("what the folder says of itself", () => {
  it("is nothing when it is none of ours, and a damaged one is said in words, with what to do", async () => {
    expect(await readAbout(await folder("says nothing"))).toBeNull();
    const damaged = await folder("damaged", [ABOUT_FILE]);
    await expect(readAbout(damaged)).rejects.toThrow(/is damaged\. Make a new, empty folder for the next backup\..*READ ME/);
    await writeFile(join(damaged, ABOUT_FILE), '{"format": 99}');
    await expect(readAbout(damaged)).rejects.toThrow(/is damaged/);
  });
});

describe("a stored file's place in it", () => {
  it("is its own name, and no name leads out of the folder", () => {
    expect(lockedPathOf(join("E:", "Fortleva"), "workspace/file")).toBe(`${["E:", "Fortleva", "files", "workspace", "file"].join(sep)}.age`);
    for (const key of ["../secret", "a/../../b", "/etc/passwd", "a\\b", "C:/x", ""]) {
      expect(() => lockedPathOf("E:", key), key).toThrow(/invalid key/);
    }
  });

  it("a size is null only for a file that is not there", async () => {
    const path = await folder("sizes", ["one"]);
    expect(await sizeOf(join(path, "one"))).toBe(1);
    expect(await sizeOf(join(path, "two"))).toBeNull();
    await renamed(join(path, "one"), join(path, "two"));
    expect(await sizeOf(join(path, "two"))).toBe(1);
    await expect(renamed(join(path, "one"), join(path, "three"))).rejects.toThrow(/ENOENT/);
  });
});

describe("side by side", () => {
  it("does each once, never more than so many together, and stops at the first that fails", async () => {
    const done: number[] = [];
    let now = 0;
    let most = 0;
    await eachOf([1, 2, 3, 4, 5, 6, 7], async (n) => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((go) => setTimeout(go, 5));
      done.push(n);
      now -= 1;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(most).toBe(3);
    await eachOf([], async () => {
      throw new Error("nothing to do");
    });
    await expect(eachOf([1, 2], async (n) => Promise.reject(new Error(`${n}`)))).rejects.toThrow("1");
  });
});

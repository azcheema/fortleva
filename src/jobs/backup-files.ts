import { readFile, readdir, rename, stat } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { assertStorageKey } from "@/storage/transport";

import { ABOUT_FILE, FILES_FOLDER, README_FILE, aboutSchema, type About } from "./backup-format";

/** A BACKUP'S FOLDER ON THE OPERATOR'S DISK (`./backup-format`): what lies where, and how it is put there. */

/** Side by side. Each file is held whole in memory, and the largest upload is 100 MB. */
const AT_ONCE = 3;

/** What a folder says of itself, or null when it is none of ours. */
export async function readAbout(folder: string): Promise<About | null> {
  let written: string;
  try {
    written = await readFile(join(folder, ABOUT_FILE), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    return aboutSchema.parse(JSON.parse(written));
  } catch {
    // It holds nothing secret and nothing that is needed: the key alone opens the rest.
    throw new Error(
      `${ABOUT_FILE} in this folder is damaged. Make a new, empty folder for the next backup. The ones that lie here may be whole all the same: ` +
        `"${README_FILE}" beside it says how they are opened by hand.`,
    );
  }
}

/** Where a stored file lies in the folder. Its name is two ids: they tell when it was uploaded, and not what it is. */
export const lockedPathOf = (folder: string, key: string): string => {
  assertStorageKey(key);
  return `${join(folder, FILES_FOLDER, ...key.split("/"))}.age`;
};

export const sizeOf = async (path: string): Promise<number | null> => {
  try {
    return (await stat(path)).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/** Windows' own virus scanner holds a file that was just written, for a moment. */
export async function renamed(from: string, to: string): Promise<void> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (tries >= 9 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw e;
      await new Promise((go) => setTimeout(go, 200 * (tries + 1)));
    }
  }
}

export async function eachOf<T>(items: readonly T[], work: (item: T) => Promise<void>, atOnce = AT_ONCE): Promise<void> {
  let next = 0;
  const one = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next]!;
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, one));
}

/** What an operating system puts into a folder by itself. */
const NOBODYS = new Set(["system volume information", "$recycle.bin", "desktop.ini", "thumbs.db", ".ds_store", ".trashes", ".fseventsd", "lost+found"]);

export type BackupFolder =
  | { readonly kind: "ours"; readonly path: string }
  /** Empty: the first backup makes it one. */
  | { readonly kind: "new"; readonly path: string }
  | { readonly kind: "refused"; readonly why: string };

/**
 * May backups lie here? In a folder of their own, and never inside the project:
 * what lies there is one `git add` away from a public repository, and an agent
 * reads it.
 */
export async function lookAtFolder(folder: string, project: string): Promise<BackupFolder> {
  const path = resolve(folder);
  const refused = (why: string): BackupFolder => ({ kind: "refused", why });
  if (path === parse(path).root) return refused(`give the backups a folder of their own, like ${join(path, "Fortleva")}.`);
  const inside = relative(resolve(project), path);
  if (!isAbsolute(inside) && inside.split(sep)[0] !== "..") {
    return refused("that is inside Fortleva's own folder, which is no place for a backup. Take a disk that is kept somewhere else.");
  }
  let names: string[];
  try {
    names = await readdir(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return refused(
        `there is no folder ${path}. Is the disk plugged in? Windows may have given it another letter this time: look, and type that one. ` +
          "Only for the very first backup on a disk: make the folder.",
      );
    }
    if (code === "ENOTDIR") return refused(`${path} is a file, not a folder.`);
    throw e;
  }
  if (names.includes(ABOUT_FILE)) return { kind: "ours", path };
  const others = names.filter((name) => !NOBODYS.has(name.toLowerCase()));
  return others.length === 0
    ? { kind: "new", path }
    : refused(`there are other things in ${path} (${others.length}). Give the backups a folder of their own.`);
}

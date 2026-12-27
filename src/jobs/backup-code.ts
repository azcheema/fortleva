import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";

import { renamed } from "./backup-files";
import { forOtherPrograms } from "./backup-policy";

/**
 * THE PROGRAM BESIDE THE DATA (`./backup-format`). It lies on GitHub and on the
 * operator's computer, and a backup is worth little on the day both are gone: so
 * every backup leaves it in the folder too, with its whole history, as one file
 * that git opens (`git clone fortleva-code.bundle fortleva`). It is public, so it
 * is not locked.
 */
const git = (project: string, ...args: readonly string[]): string | null => {
  const run = spawnSync("git", args, { cwd: project, encoding: "utf8", windowsHide: true, env: forOtherPrograms(process.env) });
  return run.status === 0 ? run.stdout.trim() : null;
};

/** The version of Fortleva's code in this folder, or null where git cannot say: a backup is read best by the code that made it. */
export const commitHere = (project = process.cwd()): string | null => git(project, "rev-parse", "HEAD");

/** The code as it was last committed, in place of the copy that lay there. Answers whether it is there and whole. */
export async function copyCode(to: string, project = process.cwd()): Promise<boolean> {
  const part = `${to}.part`;
  const branch = git(project, "branch", "--show-current");
  const made =
    git(project, "bundle", "create", part, "HEAD", ...(branch ? [branch] : [])) !== null && git(project, "bundle", "verify", part) !== null;
  if (made) await renamed(part, to);
  else await rm(part, { force: true });
  return made;
}

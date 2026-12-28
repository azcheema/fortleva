import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { commitHere, copyCode } from "./backup-code";

/** THE PROGRAM BESIDE THE DATA (C118): one file, out of which git makes the whole of it again. */
let root: string;
let project: string;
const git = (cwd: string, ...args: string[]) => {
  const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout.trim();
};
const commit = async (text: string) => {
  await writeFile(join(project, "program.txt"), text);
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", text);
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "fortleva-code-"));
  project = join(root, "project");
  await mkdir(project);
  git(project, "init", "-q", "-b", "main");
});
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

it("comes back as it was last committed, with its history, and the next copy takes the place of the last", async () => {
  const to = join(root, "a disk of its own.bundle");
  await commit("first");
  expect(await copyCode(to, project)).toBe(true);
  await commit("second");
  await writeFile(join(project, "program.txt"), "not committed");
  expect(await copyCode(to, project)).toBe(true);

  git(root, "clone", "-q", to, "back");
  expect(await readFile(join(root, "back", "program.txt"), "utf8")).toBe("second");
  expect(git(join(root, "back"), "log", "--format=%s").split("\n")).toEqual(["second", "first"]);
  expect(commitHere(join(root, "back"))).toBe(commitHere(project));
  expect((await readdir(root)).filter((name) => name.endsWith(".part"))).toEqual([]);
  // A dozen runs of git, each a program to start: on a busy computer they take longer than the suite's own limit.
}, 120_000);

it("where there is no program, or no place for it, it says so and leaves nothing", async () => {
  const empty = join(root, "empty");
  await mkdir(empty);
  expect(await copyCode(join(root, "none.bundle"), empty)).toBe(false);
  expect(commitHere(empty)).toBeNull();
  expect(await copyCode(join(root, "no such folder", "code.bundle"), project)).toBe(false);
  expect((await readdir(root)).some((name) => name.startsWith("none"))).toBe(false);
});

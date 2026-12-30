import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";

import {
  afterFirstAccounts,
  describeFirstAccounts,
  parseFirstAccountsArgs,
  passwordsFromPipedStdin,
  QUIET_START,
  QUIET_START_NAMES,
  refuseFirstAccounts,
  refuseFirstPasswords,
  refuseUsedDatabase,
  tidyFirstAccounts,
  TWO_ADDRESSES,
  workspaceSlug,
} from "./first-accounts-policy";

/** The first two accounts, with nothing running. What is written is `first-accounts.dbtest.ts`. */
const input = { owner: "anna@studio.test", operator: "anna+lingon@studio.test", name: "Anna Ek", workspace: "Studio Ek" };
const passwords = { owner: "a long daily password", operator: "a long console password" };
const argv = ["--owner", input.owner, "--operator", input.operator, "--name", input.name, "--workspace", input.workspace];

describe("who they are for", () => {
  it("takes two addresses, one name and one workspace", () => {
    expect(refuseFirstAccounts(input)).toBeNull();
    expect(parseFirstAccountsArgs(argv)).toEqual({ kind: "run", input, dryRun: false });
    expect(parseFirstAccountsArgs([...argv, "--dry-run"])).toMatchObject({ kind: "run", dryRun: true });
  });

  it("stores the addresses as the sign-in looks them up", () => {
    const tidy = tidyFirstAccounts({ owner: " Anna@Studio.test ", operator: "Anna+Lingon@studio.test", name: " Anna Ek ", workspace: " Studio Ek " });
    expect(tidy).toEqual(input);
  });

  it("refuses ONE account for both, however it is written, and says why", () => {
    const one = parseFirstAccountsArgs(["--owner", "anna@studio.test", "--operator", " ANNA@studio.test", "--name", "A", "--workspace", "B"]);
    expect(one).toMatchObject({ kind: "error" });
    expect(JSON.stringify(one)).toContain("opened again when it is lost");
  });

  it("names no address of the console that anybody could guess: this repository is public", () => {
    expect(TWO_ADDRESSES).toContain("a word of your own that stands nowhere public");
    for (const rel of ["src/jobs/first-accounts-policy.ts", "scripts/first-accounts.ts", "docs/RUNBOOK.md", "docs/recovery-sheet.html"]) {
      expect(readFileSync(join(process.cwd(), rel), "utf8"), rel).not.toMatch(/\+ops@/);
    }
  });

  it("refuses an address nobody could sign in with, naming which", () => {
    expect(refuseFirstAccounts({ ...input, owner: "anna@studio" })).toMatch(/^--owner/);
    expect(refuseFirstAccounts({ ...input, operator: "anna,ops@studio.test" })).toMatch(/^--operator/);
    expect(refuseFirstAccounts({ ...input, operator: "" })).toMatch(/^--operator/);
  });

  it("wants a name, and a workspace with something to call it by", () => {
    expect(refuseFirstAccounts({ ...input, name: "" })).toMatch(/^--name/);
    expect(refuseFirstAccounts({ ...input, name: "a".repeat(81) })).toMatch(/^--name/);
    expect(refuseFirstAccounts({ ...input, workspace: "…" })).toMatch(/^--workspace/);
    // The rule of Settings → Workspace: the client reads it as the sender of every mail.
    for (const workspace of ["a".repeat(61), "www.studio.test", "anna@studio.test"]) {
      expect(refuseFirstAccounts({ ...input, workspace }), workspace).toMatch(/^--workspace/);
    }
  });

  it("wants all four, once each, and nothing it does not know", () => {
    expect(parseFirstAccountsArgs(argv.slice(2)).kind).toBe("error");
    expect(parseFirstAccountsArgs([...argv, "--name", "Again"]).kind).toBe("error");
    expect(parseFirstAccountsArgs([...argv, "--besideOthers"]).kind).toBe("error");
    expect(parseFirstAccountsArgs([]).kind).toBe("help");
  });

  it("makes the workspace's short name from its long one", () => {
    expect(workspaceSlug("Naxdor")).toBe("naxdor");
    expect(workspaceSlug("  Åsa & Örjans Byrå AB ")).toBe("asa-orjans-byra-ab");
    expect(workspaceSlug("--- 3 ---")).toBe("3");
  });
});

describe("their passwords", () => {
  it("each meets the sign-in's rules, and the refusal names whose it was and repeats nothing", () => {
    expect(refuseFirstPasswords(input, passwords)).toBeNull();
    const short = refuseFirstPasswords(input, { ...passwords, operator: "short-pw" });
    expect(short).toMatch(/^the password for --operator/);
    expect(short).not.toContain("short-pw");
    expect(refuseFirstPasswords(input, { ...passwords, owner: input.owner })).toMatch(/^the password for --owner.*address/);
  });

  it("are not the same one", () => {
    expect(refuseFirstPasswords(input, { owner: passwords.owner, operator: passwords.owner })).toMatch(/same password/);
  });

  it("come on a pipe as exactly two lines, in that order", () => {
    expect(passwordsFromPipedStdin("one of them\nthe other\n")).toEqual({ owner: "one of them", operator: "the other" });
    expect(passwordsFromPipedStdin("one of them\r\nthe other")).toEqual({ owner: "one of them", operator: "the other" });
    expect(passwordsFromPipedStdin(`${String.fromCharCode(0xfeff)}one\ntwo\n`)).toEqual({ owner: "one", operator: "two" });
    for (const raw of ["", "only one\n", "one\ntwo\nthree\n", "one\ntwo\n\n"]) expect(passwordsFromPipedStdin(raw), raw).toBeNull();
  });
});

describe("the database", () => {
  const empty = { users: 0, workspaces: 0, permissions: 118, permissionsNeeded: 118 };

  it("must be one nobody has used, with its list of permissions in place", () => {
    expect(refuseUsedDatabase(empty)).toBeNull();
    // A code that was retired stays in the list for ever.
    expect(refuseUsedDatabase({ ...empty, permissions: 119 })).toBeNull();
    for (const permissions of [0, 117]) {
      expect(refuseUsedDatabase({ ...empty, permissions })).toMatch(new RegExp(`\\(${permissions} of 118\\).*prisma db seed.*DIRECT_URL`));
    }
  });

  it("in use, is left alone; and where nothing of anybody's is in it yet, a new one is the way on", () => {
    for (const over of [{ users: 1 }, { workspaces: 1 }]) {
      const refusal = refuseUsedDatabase({ ...empty, ...over });
      expect(refusal).toMatch(/in use/);
      expect(refusal).toContain("make a new project with an empty database");
    }
  });
});

describe("what the operator reads", () => {
  it("sees both addresses before a password is asked for, and what is switched off", () => {
    const text = describeFirstAccounts(input).join("\n");
    for (const said of [input.owner, input.operator, input.name, input.workspace, QUIET_START_NAMES]) expect(text).toContain(said);
  });

  it("is sent to set up two-factor on both, as the first thing once the app is up", () => {
    const text = afterFirstAccounts(input).join("\n");
    expect(text).toContain(`/login on the app as ${input.owner}`);
    expect(text).toContain(`/ops/login on the console as ${input.operator}`);
    expect(text).toContain("As soon as the app is up, before anything else");
    // Founder decision C122 (c): the passwords are in the password manager, so the codes are not.
    expect(text).toContain("backup codes of both on paper, never into the password manager");
    expect(text).toContain("docs/recovery-sheet.html");
  });

  it("finds what is switched off under the names the settings page gives it", () => {
    const names = en.settings.preferences.modules as Record<string, string>;
    expect(QUIET_START.map((module) => names[module]).join(", ")).toBe(QUIET_START_NAMES);
  });
});

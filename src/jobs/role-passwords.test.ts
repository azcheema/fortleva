import { describe, expect, it } from "vitest";

import {
  addressFor,
  afterNewPasswords,
  beforeNewPasswords,
  parseRolePasswordsArgs,
  refuseRoles,
  SHOWN_ONCE,
  type RolesFound,
} from "./role-passwords-policy";

const empty: RolesFound = { missing: [], workspaces: 0, connections: 0, elsewhere: 0 };

describe("new passwords for the application's two roles", () => {
  it("takes no database and no password on its command line, and changes nothing for a dry run", () => {
    expect(parseRolePasswordsArgs([])).toEqual({ kind: "run", dryRun: false, yes: false });
    expect(parseRolePasswordsArgs(["--dry-run"])).toEqual({ kind: "run", dryRun: true, yes: false });
    expect(parseRolePasswordsArgs(["--yes"])).toMatchObject({ yes: true });
    expect(parseRolePasswordsArgs(["--help"])).toEqual({ kind: "help" });
    for (const argv of [["postgresql://a:b@h/db"], ["--password", "x"], ["--rotate"]]) expect(parseRolePasswordsArgs(argv).kind, argv[0]).toBe("error");
  });

  it("has nothing to give a password to before the migrations have run", () => {
    expect(refuseRoles(empty)).toBeNull();
    expect(refuseRoles({ ...empty, missing: ["app_runtime", "app_platform"] })).toMatch(/does not have app_runtime and app_platform yet.*prisma migrate deploy/);
  });

  it("on the evening it is made there is nobody to warn, but for whoever had an address of it already", () => {
    expect(beforeNewPasswords(empty).join(" ")).toMatch(/empty and nobody is using it.*shown for it before are dead/);
    expect(afterNewPasswords(empty, null)).toEqual(["Tried: both of them open the database."]);
  });

  it.each([
    ["in use", { ...empty, workspaces: 1, connections: 1 }, "IN USE: 1 connection of the application open now."],
    // The empty one beside it on the same server: its new passwords are that one's too.
    ["empty, beside one in use", { ...empty, connections: 3, elsewhere: 3 }, "IN USE: 3 connections of the application open now, all of them to another database on this server"],
    ["in use as another one is", { ...empty, workspaces: null, connections: 3, elsewhere: 1 }, "open now, 1 of them to another database"],
  ])("one %s: Fortleva stands still, and what to do is said as urgent", (_, found, words) => {
    const before = beforeNewPasswords(found).join("\n");
    expect(before).toContain(words);
    expect(before).toMatch(/dead the moment this is done[^]*stands still/);
    expect(afterNewPasswords(found, null).join("\n")).toMatch(/Now, at once: both into Vercel.*Redeploy.*Promote[^]*Restart compute/);
    // A trial's looks the same for some minutes after `check-keys`: its addresses must not go to Vercel either.
    expect(before).toMatch(/not run on it yet\? Then a script was run on it/);
    expect(afterNewPasswords(found, null)[1]).toMatch(/trial.*nothing goes into Vercel yet/);
  });

  it("whoever runs on another database beside it is told to stop, whatever this one looks like: the new addresses are not that one's", () => {
    for (const found of [empty, { ...empty, connections: 2, elsewhere: 2 }, { ...empty, workspaces: 1, connections: 1 }, { ...empty, workspaces: 4 }, { ...empty, workspaces: null }]) {
      expect(beforeNewPasswords(found).join(" "), JSON.stringify(found)).toMatch(/another database on this server\? Then do not go on: .* dead too, and the two shown here open this database and no other\.$/);
    }
  });

  it("an empty one is nobody's, also while the last script's connections stand open", () => {
    const again = { ...empty, connections: 2 };
    expect(beforeNewPasswords(again)).toEqual(beforeNewPasswords(empty));
    expect(afterNewPasswords(again, null)).toEqual(afterNewPasswords(empty, null));
  });

  it.each([
    ["that holds workspaces", { ...empty, workspaces: 4 }, "It holds 4 workspaces, and nobody is using it"],
    // An owner whom row security hides everything from sees no workspace, which must not read as none.
    ["whose workspaces it cannot see", { ...empty, workspaces: null }, "What it holds cannot be seen from here, and nobody is using it"],
  ])("one %s and that nobody is using, a trial's or one just brought back: nothing of it goes into Vercel without a second look", (_, found, words) => {
    const before = beforeNewPasswords(found).join("\n");
    expect(before).toContain(words);
    expect(before).not.toContain("IN USE");
    const after = afterNewPasswords(found, null);
    expect(after[1]).toMatch(/trial.*brought back.*RUNBOOK §4.*nothing goes into Vercel yet/);
    expect(after[2]).toMatch(/^Does Fortleva run on it\?/);
    expect(SHOWN_ONCE.join(" ")).toMatch(/shown only this once.*Those of a trial go into this window, and nowhere else/);
  });

  it("does not call an address good that nobody has got in with, and says what was in the way", () => {
    expect(afterNewPasswords(empty, "28P01").join("\n")).toMatch(/^NOT TRIED OUT YET.*\(28P01\)/);
  });

  it("makes the address the application signs in with: on Neon through the pooled host, elsewhere where it is", () => {
    const neon = "postgresql://neondb_owner:old@ep-calm-sea-123.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    const made = "postgresql://app_runtime:0a1b@ep-calm-sea-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
    expect(addressFor(neon, "app_runtime", "0a1b")).toBe(made);
    // The owner's own pooled address, given by mistake, does not become a host that is not there.
    expect(addressFor(neon.replace("-123.", "-123-pooler."), "app_runtime", "0a1b")).toBe(made);
    expect(addressFor("postgres://owner@127.0.0.1:5432/fortleva", "app_platform", "0a1b")).toBe("postgres://app_platform:0a1b@127.0.0.1:5432/fortleva");
  });
});

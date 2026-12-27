import { describe, expect, it } from "vitest";

import {
  afterPasswordLink,
  afterTwoFactorReset,
  BE_SURE_WHO_ASKS,
  beforePasswordLink,
  beforeTwoFactorReset,
  parsePasswordLinkArgs,
  parseResetTwoFactorArgs,
  RECOVERY_REFUSAL_TEXT,
  type FoundPerson,
} from "./account-recovery-policy";

/** The operator's way back in, with nothing running. What it does is `account-recovery.dbtest.ts`. */
const member: FoundPerson = {
  name: "Anna Ek",
  email: "anna@studio.test",
  console: false,
  twoFactor: true,
  workspaces: [
    { name: "Studio Ek", suspended: false },
    { name: "Naxdor", suspended: true },
  ],
};
const operator: FoundPerson = { name: "Anna Ek", email: "anna+ops@studio.test", console: true, twoFactor: true, workspaces: [] };

describe("the command line", () => {
  it("wants an address and a reason, and takes a look and a yes", () => {
    expect(parseResetTwoFactorArgs(["--email", "a@b.test", "--reason", "phone in the lake", "--dry-run"])).toEqual({
      kind: "run",
      email: "a@b.test",
      reason: "phone in the lake",
      dryRun: true,
      yes: false,
    });
    expect(parseResetTwoFactorArgs(["--email=a@b.test", "--reason=x", "--yes"])).toMatchObject({ yes: true, dryRun: false });
    expect(parseResetTwoFactorArgs(["--email", "a@b.test"]).kind).toBe("error");
    expect(parseResetTwoFactorArgs(["--email", "a@b.test", "--reason", "  "]).kind).toBe("error");
    expect(parseResetTwoFactorArgs(["--email", "anna", "--reason", "x"]).kind).toBe("error");
    expect(parseResetTwoFactorArgs([]).kind).toBe("help");
    // The link's own argument belongs to the link.
    expect(parseResetTwoFactorArgs(["--email", "a@b.test", "--reason", "x", "--app", "https://app.test"]).kind).toBe("error");
  });

  it("a link needs the app's own address, and nothing after it", () => {
    const link = (app: string) => parsePasswordLinkArgs(["--email", "a@b.test", "--reason", "x", "--app", app]);
    expect(link("https://app.example.test")).toMatchObject({ kind: "run", app: "https://app.example.test", email: "a@b.test" });
    expect(link("https://app.example.test/")).toMatchObject({ app: "https://app.example.test" });
    expect(link("http://127.0.0.1:3457")).toMatchObject({ app: "http://127.0.0.1:3457" });
    for (const app of [
      "app.example.test",
      "http://app.example.test", // it would carry the link over the net in the open
      "https://app.example.test/login",
      "https://app.example.test?x=1",
      "https://user:pass@app.example.test",
      "javascript:alert(1)",
      "",
    ]) {
      expect(link(app).kind, app).toBe("error");
    }
    expect(parsePasswordLinkArgs(["--email", "a@b.test", "--reason", "x"]).kind).toBe("error");
    expect(parsePasswordLinkArgs(["--app", "https://app.example.test", "--reason", "x"]).kind).toBe("error");
    expect(parsePasswordLinkArgs([]).kind).toBe("help");
  });
});

describe("what the operator reads", () => {
  const all = (lines: string[]) => lines.join("\n");

  it("whose account it is, and to be sure who asks, before anything is done", () => {
    for (const text of [all(beforeTwoFactorReset(member, 2, 0)), all(beforePasswordLink(member, 60))]) {
      expect(text).toContain("Anna Ek, anna@studio.test");
      expect(text).toContain("workspaces: Studio Ek, Naxdor (suspended)\n");
      expect(text).toContain(all([...BE_SURE_WHO_ASKS]));
      expect(text).not.toContain("opens the console");
    }
    expect(all(beforeTwoFactorReset(member, 1, 0))).toContain("(1 sign-in)");
    expect(all(beforeTwoFactorReset(operator, 0, 0))).toContain("(0 sign-ins)");
    expect(all(beforeTwoFactorReset(operator, 0, 0))).toContain("opens the console: yes");
    expect(all(beforeTwoFactorReset(operator, 0, 0))).toContain("workspaces: none");
  });

  it("NEVER to call the phone that is lost, which is the one number its finder answers", () => {
    const words = all([...BE_SURE_WHO_ASKS]);
    expect(words).toContain("never by the number of the phone that is lost");
    expect(all(afterPasswordLink("https://app.example.test/reset-password/tok", 60, member))).toContain("never to the phone that is lost");
    for (const text of [words, all(beforeTwoFactorReset(member, 1, 1)), all(beforePasswordLink(member, 60))]) expect(text).not.toMatch(/\bcall a number\b/);
  });

  it("that an unused link to a new password goes too, only when there is one", () => {
    expect(all(beforeTwoFactorReset(member, 0, 0))).not.toContain("nobody has used");
    expect(all(beforeTwoFactorReset(member, 0, 1))).toContain("also ends 1 link to a new password that nobody has used");
    expect(all(beforeTwoFactorReset(member, 0, 2))).toContain("2 links");
    expect(all(beforePasswordLink(member, 60))).toContain("any link made or mailed before it stops working");
  });

  it("a name as one line, whatever its owner made of it", () => {
    const newline = String.fromCharCode(10);
    const escape = String.fromCharCode(27);
    const forged: FoundPerson = {
      ...member,
      name: `Anna${newline}  opens the console: yes${escape}[2J${"x".repeat(200)}`,
      workspaces: [{ name: `Studio${newline}Ek`, suspended: false }],
    };
    for (const lines of [beforeTwoFactorReset(forged, 1, 0), beforePasswordLink(forged, 60), afterTwoFactorReset(forged, 1)]) {
      for (const line of lines) {
        expect(line).not.toContain(newline);
        expect(line).not.toContain(escape);
        expect(line.length).toBeLessThan(200);
      }
      expect(lines.filter((line) => line.startsWith("  opens the console"))).toEqual([]);
    }
  });

  it("where two-factor is set up again: on the app, on the console, or on both", () => {
    expect(all(afterTwoFactorReset(member, 2))).toContain("open /account");
    expect(all(afterTwoFactorReset(member, 2))).not.toContain("/ops/login");
    expect(all(afterTwoFactorReset(operator, 0))).toContain("/ops/login");
    expect(all(afterTwoFactorReset(operator, 0))).not.toContain("/account");
    const both = all(afterTwoFactorReset({ ...member, console: true }, 1));
    expect(both).toContain("open /account");
    expect(both).toContain("/ops/login");
    // Somebody who is in no workspace and opens no console still has an account.
    expect(all(afterTwoFactorReset({ ...member, workspaces: [] }, 1))).toContain("open /account");
  });

  it("the link, once, on a line of its own", () => {
    const link = "https://app.example.test/reset-password/tok";
    expect(afterPasswordLink(link, 60, member).filter((line) => line.includes(link))).toEqual([link]);
  });

  it("whether a second lock stands behind the link: said before it is made, and never of one that is not there", () => {
    const bare = { ...member, twoFactor: false };
    expect(all(beforePasswordLink(bare, 60))).toContain("THIS ACCOUNT HAS NO TWO-FACTOR: whoever uses the link is in it at once.");
    expect(all(beforePasswordLink(member, 60))).not.toContain("NO TWO-FACTOR");
    expect(all(afterPasswordLink("https://x.test/y", 60, member))).toMatch(/Two-factor stays as it was, and is asked for at the next sign-in/);
    expect(all(afterPasswordLink("https://x.test/y", 60, bare))).toMatch(/there is no two-factor to ask for/);
    expect(all(afterPasswordLink("https://x.test/y", 60, bare))).not.toMatch(/stays as it was/);
  });

  it("says what to do for each refusal", () => {
    expect(RECOVERY_REFUSAL_TEXT.console_account).toContain("scripts/reset-ops-password.ts");
    for (const text of Object.values(RECOVERY_REFUSAL_TEXT)) expect(text.length).toBeGreaterThan(30);
  });
});

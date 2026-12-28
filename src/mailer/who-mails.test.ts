import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WHO MAILS WHOM (slice 151; founder decision C119 (a)). A mail to a client's
 * person is from the agency and goes through `sendToClient`; the plain `send()`
 * is from Fortleva, to somebody who knows what that is. Whoever writes a new
 * sender chooses here, by name: a client's person mailed by the plain one is
 * written to by a company they have never heard of.
 */
const SRC = join(__dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : files(path);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|dbtest)\.tsx?$/.test(entry.name) ? [path] : [];
  });
const sources = files(SRC).map((path) => ({ name: relative(SRC, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));

/** Every import of the mailer or of a file in it, and what is taken from it. */
const taken = (text: string): string[] =>
  [...text.matchAll(/(?:import|export)\s+(?:type\s+)?(\{[^}]*\}|\*[^;"']*|[\w$]+)\s+from\s+"([^"]+)"/g)]
    .filter(([, , from]) => /(?:^|\/)mailer(?:\/index)?$/.test(from!) || from === "./index")
    .flatMap(([, names]) => (names!.startsWith("{") ? names!.slice(1, -1).split(",").map((n) => n.trim().split(/\s+as\s+/)[0]!) : [names!]));

describe("the plain send()", () => {
  it("is used by these files alone, and none of them writes to a client's person with it", () => {
    const senders = sources.filter(({ name, text }) => (name.startsWith("mailer/") ? name === "mailer/client-mail.ts" : true) && taken(text).includes("send"));
    expect(senders.map((s) => s.name).sort()).toEqual([
      "auth/account-security.ts", // a member, about their own account
      "auth/factor-enrolled.ts", // a member, about their own second factor
      "auth/member-recovery.ts", // a member's reset, and the confirmation of an address
      "jobs/job-alarm.ts", // whoever runs Fortleva
      "jobs/outbox.ts", // the worker: the team's mail; a client's goes by `sendToClient`
      "mailer/client-mail.ts", // which IS `sendToClient`
      "members/invites.ts", // somebody asked to join the team
      "notify/reply-address.ts", // the mailbox the workspace wants its answers in
    ]);
  });

  it("is never taken under another name, nor the whole mailer with it", () => {
    for (const { name, text } of sources) {
      if (name.startsWith("mailer/")) continue;
      expect(taken(text).filter((n) => n.startsWith("*")), name).toEqual([]);
      expect(text, name).not.toMatch(/import\(\s*"(?:@\/|[./]+)mailer(?:\/index)?"\s*\)/);
    }
  });

  it("is given another's name in one place", () => {
    const naming = sources.filter(({ text }) => /\bfromName\b/.test(text)).map((s) => s.name);
    expect(naming.sort()).toEqual(["mailer/client-mail.ts", "mailer/index.ts"]);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import en from "../messages/en.json";
import sv from "../messages/sv.json";

/**
 * THE WORDS ON THE SCREEN (founder decision C120 (c), UI.md §8.1): "every hard
 * word on the screens gets a plain one". The code keeps its own words for the
 * same things, so the next message is always written beside them, and a
 * `vault.*` key asks to be answered with "vault". This is what says no.
 *
 * A word that has to come back is a decision about the product and not a test to
 * be mended: UI.md's table and the Guide use the same words as these messages.
 */
const REPLACED = {
  en: [
    /\bvaults?\b/i, // Logins
    /\btriag/i, // Requests
    /\bback-?log/i, // List, and Later for the stage
    /\btimelines?\b/i, // Milestones; Schedule; What has happened
    /\bcommand palette\b/i, // Search
    /\bassets?\b/i, // Domains and licences
    /\bassignees?\b/i, // Person
    /\bepics?\b/i, // Big task
    /\bunallocated\b/i, // Not on a task
    /\bpreferences?\b/i, // Workspace
    /\brevok/i, // Cancel, Stop, End
    /\bentitle/i, // your plan
    /\binstant task/i, // Without a project
    /\brepric/i, // Change logged hours
    /\bthreshold/i, // a limit
    /\bunassigned\b/i, // Nobody yet
    /\bvisibility\b/i, // Who can see it
  ],
  sv: [
    /\bvalv/i,
    /\btriag/i,
    /\bback-?log/i,
    /\btidslinj/i,
    /\bkommandopalett/i,
    /\bassignee/i,
    /\bepic/i,
    /\bofördela/i,
    /\bmodul/i,
    /\bepik/i,
    /\bsnabbuppgift/i,
    /\bomprissätt/i,
    /\btrösk/i,
    /\bpreferens/i,
    /\bsynlighet/i,
  ],
} as const;

/** The design page is a developer's: it exists only while developing, and names the parts it shows. */
const DEVELOPERS = "design.";

/** A message as it is read: `{revoked}` is a number's place, and nobody sees its name. */
const read = (text: string): string => text.replace(/\{\s*\w+\s*(?=[,}])/g, "{");

type Tree = { [key: string]: string | Tree };
const messages = (tree: Tree, prefix = ""): [key: string, text: string][] =>
  Object.entries(tree).flatMap(([k, v]) =>
    typeof v === "string" ? [[`${prefix}${k}`, v] as [string, string]] : messages(v, `${prefix}${k}.`),
  );

/** The emails, whose sentences stand in the code with both languages beside each other. */
const MAILS = [
  "src/notify/templates.ts",
  "src/notify/client-templates.ts",
  "src/notify/digest.ts",
  "src/notify/client-digest.ts",
  "src/notify/client-news.ts",
  "src/notify/report-mail.ts",
  "src/notify/reply-address.ts",
  "src/auth/account-security.ts",
  "src/auth/factor-enrolled.ts",
  "src/auth/member-recovery.ts",
  "src/auth/portal.ts",
  "src/clients/contact-access.ts",
  "src/clients/address-notice.ts",
  "src/jobs/job-alarm.ts",
  "src/members/invites.ts",
];

/** What a source file says in sentences: its strings of more than one word, without the comments. */
const sentences = (source: string): string[] =>
  [
    ...source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/ .*$/gm, "")
      .matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g),
  ]
    .map((m) => m[1] ?? m[2] ?? "")
    .filter((text) => text.includes(" "));

describe("the words on the screen", () => {
  for (const [locale, tree] of [
    ["en", en],
    ["sv", sv],
  ] as const) {
    it(`says nothing in the code's own words (${locale})`, () => {
      const old = messages(tree as Tree)
        .filter(([key]) => !key.startsWith(DEVELOPERS))
        .filter(([, text]) => REPLACED[locale].some((word) => word.test(read(text))))
        .map(([key, text]) => `${key}: ${text}`);
      expect(old).toEqual([]);
    });
  }

  it("nor do the emails", () => {
    for (const file of MAILS) {
      const said = sentences(readFileSync(join(process.cwd(), file), "utf8"));
      expect(said.length, file).toBeGreaterThan(0);
      expect(said.filter((text) => [...REPLACED.en, ...REPLACED.sv].some((word) => word.test(text))), file).toEqual([]);
    }
  });
});

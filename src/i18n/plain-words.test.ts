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
});

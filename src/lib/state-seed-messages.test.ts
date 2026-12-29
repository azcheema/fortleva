import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { STATE_SEED_KEYS, type StateSeedKey } from "./enum-map";

/**
 * The default stages' names, pinned against the REAL catalogues.
 *
 * A stage nobody has renamed has no name in the database and is drawn through
 * `t(seedKey)`, so a slip in a catalogue renames a column on every board at
 * once, and nothing else would catch it. Changing one is a deliberate act that
 * has to come here first: slice 155 made Backlog "Later" and Triage "New
 * request" (founder decision C120 (c)). A project from before 2026-09-01 has
 * the words of then in its rows, and keeps them until somebody renames a stage.
 */

const DEFAULT_STAGES: Record<"en" | "sv", Record<StateSeedKey, string>> = {
  en: {
    BACKLOG: "Later",
    TODO: "To do",
    IN_PROGRESS: "In progress",
    IN_REVIEW: "In review",
    DONE: "Done",
    CANCELLED: "Cancelled",
    TRIAGE: "New request",
  },
  sv: {
    BACKLOG: "Senare",
    TODO: "Att göra",
    IN_PROGRESS: "Pågår",
    IN_REVIEW: "Granskning",
    DONE: "Klar",
    CANCELLED: "Avbruten",
    TRIAGE: "Ny förfrågan",
  },
};

const seedMessages = (catalogue: typeof en | typeof sv): Record<string, string> =>
  (catalogue as { projects: { states: { seed: Record<string, string> } } }).projects.states.seed;

describe("projects.states.seed", () => {
  it.each(["en", "sv"] as const)("%s carries exactly the seven seed keys", (locale) => {
    const messages = seedMessages(locale === "en" ? en : sv);
    expect(Object.keys(messages).sort()).toEqual([...STATE_SEED_KEYS].sort());
  });

  it.each(["en", "sv"] as const)(
    "%s calls each of them what it is agreed to be called",
    (locale) => {
      const messages = seedMessages(locale === "en" ? en : sv);
      for (const key of STATE_SEED_KEYS) {
        expect(messages[key]).toBe(DEFAULT_STAGES[locale][key]);
      }
    },
  );

  it("never renders a label that is its own key — the raw-enum-on-screen failure", () => {
    for (const catalogue of [en, sv]) {
      const messages = seedMessages(catalogue);
      for (const key of STATE_SEED_KEYS) {
        expect(messages[key]).toBeTruthy();
        expect(messages[key]).not.toBe(key);
      }
    }
  });

  it("does NOT reuse the stateCategory catalogue, which is a different axis", () => {
    // Six categories, seven seed keys, and the Swedish differs
    // ("Klart"/"Avbrutet" vs "Klar"/"Avbruten"). Reusing it would
    // silently change what every Swedish tenant reads.
    const categories = (sv as { states: { stateCategory: Record<string, string> } }).states
      .stateCategory;
    expect(Object.keys(categories)).not.toContain("IN_REVIEW");
    expect(seedMessages(sv)["DONE"]).not.toBe(categories["DONE"]);
  });
});

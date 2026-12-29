import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PORTAL_QUESTIONS } from "@/app/(portal)/portal/guide/guide";
import { PERMISSIONS, type TemplateKey } from "@/authz/catalog";
import { inASentence, type Says } from "@/lib/guide-words";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { flatNav, NAV, visibleNav } from "../nav";
import { GUIDE_CODES, GUIDE_GROUPS, inTwoColumns, isFor, JOB, PICTURE, QUESTIONS, type Way } from "./guide";

/**
 * TWO GUIDES THAT CANNOT DRIFT FROM THE SCREENS (slice 157; C120 (d)): what an
 * answer quotes is a message that stands on a screen, where it leads is a page
 * of the menu, and who it is for is a code that exists.
 */

const LANGUAGES = { en, sv } as const;
const at = (messages: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((here, key) => (here as Record<string, unknown> | undefined)?.[key], messages);
const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

type Question = { readonly id: string; readonly steps: number; readonly says: Says };
/** `{agency}` is no name of an answer's own: the portal puts it in every text of its own (`src/i18n/request.ts`). */
const GUIDES: readonly { name: string; root: string; questions: readonly Question[]; given: readonly string[] }[] = [
  { name: "the agency's", root: "guide", questions: QUESTIONS, given: [] },
  { name: "the client's", root: "portal.guide", questions: PORTAL_QUESTIONS, given: ["agency"] },
];

describe.each(GUIDES)("$name guide", ({ root, questions, given }) => {
  it("asks each question once, and has its answer, step for step, in both languages", () => {
    const ids = questions.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [language, messages] of Object.entries(LANGUAGES)) {
      const asked = at(messages, `${root}.questions`) as Record<string, string>;
      const answers = at(messages, `${root}.answers`) as Record<string, Record<string, string>>;
      // No text without its question either: it would be written, translated and never read.
      expect(Object.keys(asked).sort(), language).toEqual([...ids].sort());
      expect(Object.keys(answers).sort(), language).toEqual([...ids].sort());
      for (const q of questions) {
        const steps = Array.from({ length: q.steps }, (_, i) => `s${i + 1}`);
        expect(Object.keys(answers[q.id]!), `${language} ${q.id}`).toEqual(steps);
      }
    }
  });

  it("quotes the screen and nothing else: every name has its message, and every message its place", () => {
    for (const [language, messages] of Object.entries(LANGUAGES)) {
      for (const q of questions) {
        const asked = at(messages, `${root}.questions.${q.id}`) as string;
        const steps = Object.values(at(messages, `${root}.answers.${q.id}`) as Record<string, string>);
        const used = [asked, ...steps].flatMap(names).filter((name) => !given.includes(name));
        expect([...new Set(used)].sort(), `${language} ${q.id}`).toEqual(Object.keys(q.says).sort());
        for (const step of steps) {
          // What stands on the screen is set apart as such, and nothing else is.
          const apart = [...step.matchAll(/<b>(.*?)<\/b>/g)].map((m) => m[1]!);
          expect(apart, `${language} ${q.id}`).toEqual(names(step).filter((name) => !given.includes(name)).map((name) => `{${name}}`));
        }
        for (const path of Object.values(q.says)) {
          const words = at(messages, path);
          expect(typeof words, `${language} ${q.id}: ${path}`).toBe("string");
          // A text with a gap of its own cannot be quoted: nobody here knows what to put in it.
          expect(words, `${language} ${q.id}: ${path}`).not.toMatch(/[{<]/);
        }
      }
    }
  });
});

describe("who the agency's guide is for, and where it leads", () => {
  it("asks codes that exist, and none that wants a fresh code from the phone", () => {
    const known = new Map(PERMISSIONS.map((p) => [p.code, p]));
    for (const code of GUIDE_CODES) {
      expect(known.has(code), code).toBe(true);
      expect(known.get(code)!.requiresMfa, code).toBe(false);
      expect(known.get(code)!.deprecated, code).toBeUndefined();
    }
  });

  it("has a question in every group, and a text for each group, thing and step", () => {
    for (const group of GUIDE_GROUPS) expect(QUESTIONS.some((q) => q.group === group), group).toBe(true);
    for (const messages of Object.values(LANGUAGES)) {
      expect(Object.keys(messages.guide.groups).sort()).toEqual([...GUIDE_GROUPS].sort());
      expect(Object.keys(messages.guide.picture.things).sort()).toEqual(PICTURE.map((thing) => thing.id).sort());
      expect(Object.keys(messages.guide.job.steps).sort()).toEqual(JOB.map((step) => step.id).sort());
      for (const thing of PICTURE) expect(typeof at(messages, thing.name), thing.name).toBe("string");
    }
  });

  it("leads to pages of the menu, and to places that are on them", () => {
    const pages = new Map(flatNav(NAV).map((entry) => [entry.id, entry]));
    const ways: readonly Way[] = [...JOB.map((step) => step.go), ...QUESTIONS.flatMap((q) => (q.go ? [q.go] : []))];
    for (const go of ways) {
      const entry = pages.get(go.page);
      expect(entry, go.page).toBeDefined();
      if (!go.at) continue;
      const folder = join(process.cwd(), "src", "app", "(tenant)", "(authed)", ...entry!.href.split("/").filter(Boolean));
      const files = readdirSync(folder).filter((f) => f.endsWith(".tsx"));
      const has = files.some((f) => readFileSync(join(folder, f), "utf8").includes(`id="${go.at}"`));
      expect(has, `${entry!.href}#${go.at}`).toBe(true);
    }
  });
});

/** What somebody in one of the four roles may do, with the client portal open or closed; never a ✦ code, as `accessibleCodes`. */
const heldBy = (role: TemplateKey, portal: boolean): Set<string> =>
  new Set(
    PERMISSIONS.filter((p) => p.seeded.includes(role) && !p.requiresMfa && !p.deprecated && (portal || p.module !== "portal")).map((p) => p.code),
  );

describe.each(["owner", "manager", "admin", "employee"] as const)("what the guide says to: %s", (role) => {
  const held = heldBy(role, true);
  const menu = flatNav(visibleNav(NAV, (code) => held.has(code)));
  const pages = new Set(menu.map((entry) => entry.id));
  const names = new Set(menu.map((entry) => `nav.${entry.labelKey}`));

  it("nothing about a page that is not in their menu, by its button or by its name", () => {
    const here = [...JOB, ...QUESTIONS].filter((line) => isFor(line, held, true));
    expect(here.length).toBeGreaterThan(5);
    for (const line of here) {
      if (line.go) expect(pages, line.id).toContain(line.go.page);
      if (!("says" in line)) continue;
      for (const path of Object.values(line.says).filter((p) => p.startsWith("nav."))) expect(names, line.id).toContain(path);
    }
  });

  it("nothing about the client portal while the workspace has it closed", () => {
    const closed = heldBy(role, false);
    const speaks = (id: string, root: string) =>
      Object.values(LANGUAGES).some((messages) => /portal/i.test(JSON.stringify(at(messages, `${root}.${id}`))));
    const questions = QUESTIONS.filter((q) => isFor(q, closed, false)).map((q) => q.id);
    const steps = JOB.filter((step) => isFor(step, closed, false)).map((step) => step.id);
    // The clients' group is about the portal, but for its first question.
    expect(questions.filter((id) => id !== "addClient" && QUESTIONS.find((q) => q.id === id)!.group === "clients")).toEqual([]);
    expect(questions.filter((id) => speaks(id, "guide.questions") || speaks(id, "guide.answers"))).toEqual([]);
    expect(steps.filter((id) => speaks(id, "guide.job.steps"))).toEqual([]);
    expect(steps).not.toContain("tell");
  });
});

describe("the cards in two columns", () => {
  const cut = (...heights: number[]) => inTwoColumns(heights, (h) => h);

  it("cuts where the two are most even, and keeps the order", () => {
    expect(cut(10, 13, 6, 9, 5, 8)).toEqual([
      [10, 13],
      [6, 9, 5, 8],
    ]);
    expect(cut(1, 1, 8)).toEqual([[1, 1], [8]]);
    expect(cut(8, 1, 1)).toEqual([[8], [1, 1]]);
    expect(cut(3, 3)).toEqual([[3], [3]]);
  });

  it("has no empty column", () => {
    expect(cut()).toEqual([]);
    expect(cut(4)).toEqual([[4]]);
  });
});

describe("a name in a sentence", () => {
  it("loses the dots that say a question follows, and nothing else", () => {
    expect(inASentence("Issue invoice…")).toBe("Issue invoice");
    expect(inASentence("Send...")).toBe("Send");
    expect(inASentence("What the client sees")).toBe("What the client sees");
    expect(inASentence("Acme Inc.")).toBe("Acme Inc.");
  });
});

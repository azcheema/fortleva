import { readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { projectTabs, type ProjectTabCaps } from "./project-tabs";

const ALL: ProjectTabCaps = { files: true, logins: true, time: true, portal: true };
const NONE: ProjectTabCaps = { files: false, logins: false, time: false, portal: false };
const BASE = "/projects/ACME";

/** The strip's own rule (`TabNav`): which tabs are lit on an address. */
const lit = (pathname: string, may = ALL) =>
  projectTabs(BASE, may, (key) => key)
    .filter((tab) => {
      const owns = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
      return (tab.exact ? pathname === tab.href : owns(tab.href)) || (tab.also ?? []).some(owns);
    })
    .map((tab) => tab.label);

describe("a project's tabs (C120 (b))", () => {
  it("are the founder's eight, in their order, in both languages", () => {
    const named = (words: Record<string, string>) => projectTabs(BASE, ALL, (key) => words[key]!).map((tab) => tab.label);
    expect(named(en.projects.tabs)).toEqual([
      "Overview", "Tasks", "Milestones", "Updates", "Files", "Logins", "Time", "Client portal",
    ]);
    expect(named(sv.projects.tabs)).toEqual([
      "Översikt", "Uppgifter", "Milstolpar", "Uppdateringar", "Filer", "Inloggningar", "Tid", "Kundportal",
    ]);
  });

  it("leave out what the reader may not open, and keep the rest in order", () => {
    expect(projectTabs(BASE, NONE, (key) => key).map((tab) => tab.label)).toEqual(["overview", "tasks", "timeline", "updates"]);
    expect(projectTabs(BASE, { ...NONE, time: true }, (key) => key).map((tab) => tab.label)).toEqual([
      "overview", "tasks", "timeline", "updates", "time",
    ]);
  });

  it("light exactly one tab on every page a project has", () => {
    // Read off the folders, so a page added later without a tab of its own is found here.
    const pages = readdirSync(__dirname, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "item-panel")
      .map((entry) => entry.name);
    expect(pages).toContain("board");
    for (const page of pages) {
      // The Team page only leads on to the Overview.
      if (page === "team") continue;
      expect([page, lit(`${BASE}/${page}`).length]).toEqual([page, 1]);
      expect([page, lit(`${BASE}/${page}/7`).length]).toEqual([page, 1]);
    }
    expect(lit(BASE)).toEqual(["overview"]);
    expect(lit(`${BASE}/settings`)).toEqual(["overview"]);
    expect(lit(`${BASE}/backlog`)).toEqual(["tasks"]);
    expect(lit(`${BASE}/items/7`)).toEqual(["tasks"]);
    expect(lit(`${BASE}/money`)).toEqual(["time"]);
  });
});

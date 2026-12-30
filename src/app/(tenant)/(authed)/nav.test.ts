import { describe, expect, it, vi } from "vitest";

import { permissionsForTemplate, type TemplateKey } from "@/authz/catalog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

import { flatNav, NAV, NAV_GROUPS, RAIL_CODES, SETTINGS, SETTINGS_AREAS, SETTINGS_CODES, visibleNav } from "./nav";

/**
 * The menu in groups and the Settings page (founder decision C120 (a)): an entry
 * without its group would vanish from the menu, one without its part from the
 * page, and one without its line would be drawn as the name of a key.
 */
describe("the menu", () => {
  it("stands in its groups, in their order, and only Search has none: its place is the header", () => {
    const groups = NAV.filter((e) => e.group).map((e) => NAV_GROUPS.indexOf(e.group!));
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
    expect(new Set(groups).size).toBe(NAV_GROUPS.length);
    expect(NAV.filter((e) => !e.group).map((e) => e.id)).toEqual(["search"]);
  });

  it("names an entry once, and leads to a page once", () => {
    const all = flatNav(NAV);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(new Set(all.map((e) => e.href)).size).toBe(all.length);
  });

  it("has a word for every entry and every group, in both languages", () => {
    for (const messages of [en, sv]) {
      const words = messages.nav as Record<string, string>;
      for (const e of flatNav(NAV)) expect(words[e.labelKey], e.id).toBeTruthy();
      for (const key of ["groupWork", "groupClients", "groupMoney"]) expect(words[key], key).toBeTruthy();
    }
  });
});

describe("the Settings page", () => {
  it("has a part for everything on it, and none of the parts is empty", () => {
    for (const e of SETTINGS) expect(SETTINGS_AREAS, e.id).toContain(e.area);
    for (const area of SETTINGS_AREAS) expect(SETTINGS.some((e) => e.area === area && !e.devOnly), area).toBe(true);
  });

  it("says in a line of its own what each one is for, in both languages", () => {
    for (const messages of [en, sv]) {
      const { what, areas } = messages.settings.index;
      expect(Object.keys(what).sort()).toEqual(SETTINGS.map((e) => e.id).sort());
      expect(Object.keys(areas).sort()).toEqual([...SETTINGS_AREAS].sort());
    }
  });

  it("asks for no code the menu did not ask for", () => {
    for (const code of SETTINGS_CODES) expect(RAIL_CODES).toContain(code);
  });

  it("has Hourly rates for an admin, as for an owner and a manager, and none for an employee (slice 159)", () => {
    const has = (key: TemplateKey) => {
      const codes = new Set(permissionsForTemplate(key).map((perm) => perm.code));
      return flatNav(visibleNav(NAV, (code) => codes.has(code))).some((e) => e.id === "rates");
    };
    expect((["owner", "manager", "admin", "employee"] as const).map(has)).toEqual([true, true, true, false]);
  });

  it("is there for a member who may do nothing: their own account and their own notices", () => {
    vi.stubEnv("NODE_ENV", "production");
    const menu = visibleNav(NAV, () => false);
    vi.unstubAllEnvs();
    expect(menu.map((e) => e.id)).toEqual(["home", "inbox", "guide", "settings", "search"]);
    expect(menu.find((e) => e.id === "settings")!.children!.map((e) => e.id)).toEqual(["account", "notifications"]);
  });
});

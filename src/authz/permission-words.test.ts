import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import { beyondYours, BUILT_IN_ROLES, inRoleOrder, wordsOfRole, type PermissionWords, type RoleWords } from "@/members/role-words";

import { PERMISSIONS, PERMISSIONS_IN_USE, permissionsForTemplate, type TemplateKey } from "./catalog";
import { PERMISSION_AREAS } from "./permission-areas";

/**
 * THE WORDS OF THE ROLES PAGE (slice 158). A code that nobody named, or that no
 * part of the list holds, would be a permission an owner cannot see and cannot
 * take away; and a sentence that says "sees no invoices" of a role which one day
 * may see them would be believed. So a new code, and a change to who is seeded
 * with what, stops here until the words follow.
 */
const LANGUAGES = [
  ["en", en],
  ["sv", sv],
] as const;
const roleWords = (locale: "en" | "sv") =>
  createTranslator({ locale, messages: locale === "en" ? en : sv, namespace: "roles" }) as unknown as RoleWords;
const permissionWords = (locale: "en" | "sv") =>
  createTranslator({ locale, messages: locale === "en" ? en : sv, namespace: "permissions" }) as unknown as PermissionWords;

const inUse = PERMISSIONS_IN_USE.map((perm) => perm.code);
const listed = PERMISSION_AREAS.flatMap((area) => area.permissions.map((perm) => perm.code));

describe("what a role may do, in words", () => {
  it("every code in use stands in one part of the list, once, and no other code does", () => {
    expect([...listed].sort()).toEqual([...inUse].sort());
    expect(inUse.length).toBeLessThan(PERMISSIONS.length);
  });

  it.each(LANGUAGES)("%s: each has a name of its own, and nothing else has", (_, words) => {
    const names = Object.entries(words.permissions).flatMap(([resource, verbs]) =>
      Object.entries(verbs).map(([verb, name]) => [`${resource}:${verb}`, name] as const),
    );
    expect(names.map(([code]) => code).sort()).toEqual([...inUse].sort());
    const seen = names.map(([, name]) => name.trim());
    expect(seen.filter((name, i) => name === "" || seen.indexOf(name) !== i)).toEqual([]);
    // They go on from "may" and stand in a list: no full stop, a capital first, and no code in them.
    expect(seen.filter((name) => /[.:]$|^\p{Ll}|\w:\w/u.test(name))).toEqual([]);
    expect(Object.keys(words.roles.areas).sort()).toEqual(PERMISSION_AREAS.map((area) => area.area).sort());
  });
});

/** Each phrase of a built-in role's sentence, and the codes that make it true or would make it false. */
const CLAIMS: Record<TemplateKey, readonly { says: string; may?: readonly string[]; not?: readonly string[] }[]> = {
  owner: [
    { says: "May do everything.", may: inUse },
    {
      says: "Only an owner sees what an hour costs you, switches parts of Fortleva on and off, connects Fortnox, and downloads everything or all logins.",
      may: ["rate:view_cost", "settings:manage_modules", "invoice:connect_bookkeeping", "tenant:export", "credential:export"],
    },
  ],
  manager: [
    {
      says: "Runs the work: clients, projects, tasks, contracts and the team's hours.",
      may: ["client:create", "project:create", "work_item:delete", "contract:send", "time:view_team"],
    },
    { says: "Can prepare an invoice but not issue or send one", may: ["invoice:create", "invoice:edit"], not: ["invoice:issue", "invoice:send"] },
    { says: "can't invite colleagues or change the company's settings", not: ["member:invite", "settings:edit"] },
  ],
  admin: [
    {
      says: "invoices from start to finish, contracts, what clients pay per hour and the settings",
      may: [
        "invoice:create", "invoice:issue", "invoice:send", "invoice:record_payment", "invoice:credit",
        "contract:create", "contract:send", "rate:view_bill", "rate:manage_bill", "settings:edit",
      ],
    },
    { says: "can invite other admins", may: ["member:invite", "member:manage_roles"] },
    { says: "Works on tasks too", may: ["work_item:create", "work_item:edit"] },
    { says: "doesn't start or run projects", not: ["project:create", "project:edit", "project:manage_versions"] },
  ],
  employee: [
    { says: "Works on the clients and projects they are on", not: ["client:view_all"] },
    { says: "tasks, files, milestones and their own hours", may: ["work_item:edit", "document:upload", "project:manage_versions", "time:track"], not: ["time:view_team"] },
    { says: "Sees no invoices and no contracts.", not: ["invoice:view", "contract:view"] },
  ],
};

describe("the four roles that come with Fortleva", () => {
  it.each(Object.entries(CLAIMS) as [TemplateKey, (typeof CLAIMS)[TemplateKey]][])("%s: its sentence is what it is seeded with", (key, claims) => {
    const holds = new Set(permissionsForTemplate(key).map((perm) => perm.code));
    const { what } = wordsOfRole(roleWords("en"), { name: "", isSystem: true, templateKey: key });
    for (const { says, may = [], not = [] } of claims) {
      expect(what).toContain(says);
      expect(may.filter((code) => !holds.has(code)), `"${says}" is not true of ${key}`).toEqual([]);
      expect(not.filter((code) => holds.has(code)), `"${says}" is not true of ${key}`).toEqual([]);
    }
  });

  it("what only an owner does is seeded on nobody else", () => {
    const only = CLAIMS.owner[1]!.may!;
    const others = (["manager", "admin", "employee"] as const).flatMap((key) => permissionsForTemplate(key).map((perm) => perm.code));
    expect(only.filter((code) => others.includes(code))).toEqual([]);
  });

  // Nobody gives a role that may do more than their own (`assertActorHoldsAll`): the office manager made an
  // Admin "for colleagues and their roles" was refused at the first ordinary invitation.
  it("an admin can give the Admin role and none of the other three", () => {
    const codes = (key: TemplateKey) => permissionsForTemplate(key).map((perm) => perm.code);
    const admins = new Set(codes("admin"));
    expect(BUILT_IN_ROLES.filter((key) => codes(key).every((code) => admins.has(code)))).toEqual(["admin"]);
  });

  it("they are named in the reader's language, stand first, and an own role keeps what it was given", () => {
    const row = (name: string, templateKey: string | null, isSystem = true) => ({ name, templateKey, isSystem, description: " Books " });
    const own = row("Ekonomi", null, false);
    const rows = [row("Admin", "admin"), row("CEO", "owner"), own, row("Employee", "employee"), row("Manager", "manager")];
    expect(inRoleOrder(rows).map((role) => wordsOfRole(roleWords("sv"), role).name)).toEqual([
      "Ägare", "Chef", "Administratör", "Medarbetare", "Ekonomi",
    ]);
    expect(wordsOfRole(roleWords("en"), own)).toEqual({ name: "Ekonomi", what: "Books" });
    expect(wordsOfRole(roleWords("en"), { ...own, description: null }).what).toBeNull();
    for (const [, words] of LANGUAGES) expect(Object.keys(words.roles.builtIn)).toEqual([...BUILT_IN_ROLES]);
  });
});

describe("a refusal names what it would have taken", () => {
  const says = (locale: "en" | "sv", missing: string[]) => beyondYours(roleWords(locale), permissionWords(locale), missing);

  it("one, several in the list's order, and none that a page shows", () => {
    expect(says("en", ["invoice:issue"])).toBe(
      "That takes something you may not do yourself: “Issue invoices: give them their number”. Ask an owner.",
    );
    expect(says("en", ["settings:edit", "invoice:issue", "billing:view", "project:edit"])).toBe(
      "That takes more than you may do yourself: “Change a project's details, status and short name”, and 2 more. Ask an owner.",
    );
    expect(says("sv", ["invoice:issue"])).toBe(
      "Det kräver något som du själv inte får göra: ”Utfärda fakturor: ge dem deras nummer”. Fråga en ägare.",
    );
    expect(says("en", ["billing:view"])).toBe("That takes more than you may do yourself. Ask an owner.");
  });
});

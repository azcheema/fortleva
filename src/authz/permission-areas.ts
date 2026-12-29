import { PERMISSIONS_IN_USE, type PermissionDef } from "./catalog";

/**
 * WHAT A ROLE MAY DO, IN THE ORDER A PERSON READS IT (the roles page; slice 158).
 *
 * By the part of Fortleva it is about, and in each part from looking to
 * changing to taking away. The catalogue's own `module` is the switch that
 * closes a code, and no place where somebody would look for it: the keeping of
 * a client's contacts belongs to the portal's module, and members, roles,
 * agreements and settings all to `core`.
 *
 * Written as a resource and its verbs, never as the whole code with its colon:
 * `enforcement.test.ts` takes a code that stands in `src/` for the place that
 * guards it, and this file guards nothing.
 *
 * What each one is CALLED are the messages under `permissions`, by the same
 * resource and verb. `permission-words.test.ts` holds the three together: every
 * code in use stands here once and has a name in both languages.
 */
const AREAS = [
  ["clients", { client: ["view", "view_all", "create", "edit", "delete", "manage_assignments", "manage_contacts"] }],
  [
    "projects",
    {
      project: ["view", "create", "edit", "manage_versions", "manage_assignments", "manage_portal", "delete"],
      project_template: ["manage"],
    },
  ],
  [
    "tasks",
    {
      work_item: ["view", "create", "edit", "approve", "delete", "change_visibility", "triage", "triage_decline"],
      comment: ["create", "edit_any", "delete", "change_visibility"],
      workflow: ["manage"],
      label: ["manage"],
    },
  ],
  ["updates", { project_update: ["view", "create", "publish", "change_visibility"] }],
  ["files", { document: ["view", "upload", "edit", "delete", "change_visibility"] }],
  [
    "time",
    {
      time: ["track", "view_team", "edit_any", "delete_any", "export", "write_off", "reprice"],
      time_report: ["manage", "publish"],
      work_type: ["manage"],
    },
  ],
  ["rates", { rate: ["view_bill", "manage_bill", "view_cost", "manage_cost"], budget: ["view", "manage"] }],
  [
    "invoices",
    {
      invoice: [
        "view",
        "create",
        "edit",
        "generate_from_time",
        "delete",
        "issue",
        "send",
        "record_payment",
        "credit",
        "export",
        "manage_series",
        "connect_bookkeeping",
      ],
    },
  ],
  ["agreements", { service: ["view", "create", "edit", "delete"] }],
  ["contracts", { contract: ["view", "create", "edit", "send", "delete", "manage_templates"] }],
  ["reports", { report: ["view", "upload", "delete", "view_portfolio"] }],
  [
    "logins",
    { credential: ["view", "reveal", "create", "edit", "delete", "share", "change_visibility", "unseal", "export"] },
  ],
  ["assets", { asset: ["view", "manage", "delete"] }],
  [
    "team",
    {
      member: ["view", "invite", "manage_roles", "remove", "reset_two_factor"],
      role: ["view", "create", "edit", "delete"],
    },
  ],
  ["settings", { settings: ["view", "edit", "manage_modules"], tenant: ["export"] }],
] as const satisfies readonly (readonly [area: string, verbs: Readonly<Record<string, readonly string[]>>])[];

export type PermissionArea = (typeof AREAS)[number][0];

const IN_USE = new Map(PERMISSIONS_IN_USE.map((perm) => [perm.code, perm]));

export const PERMISSION_AREAS: readonly { area: PermissionArea; permissions: readonly PermissionDef[] }[] = AREAS.map(
  ([area, resources]) => ({
    area,
    permissions: Object.entries<readonly string[]>(resources).flatMap(([resource, verbs]) =>
      verbs.flatMap((verb) => IN_USE.get(`${resource}:${verb}`) ?? []),
    ),
  }),
);

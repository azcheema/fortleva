import { parseOperatorArgs } from "./operator-cli";

/**
 * NEW PASSWORDS FOR THE TWO ROLES THE APPLICATION SIGNS IN WITH (RUNBOOK §11 step
 * 9; `./role-passwords`). Once on the evening a database is made, and again when
 * one was brought back into a new one (§4). When somebody else may know the old
 * ones, Neon's own button does the same from any browser (§8).
 *
 * THE OLD ADDRESSES ARE DEAD THE MOMENT IT IS DONE, and not those of this database
 * alone: a role and its password are the SERVER's, which at Neon is a branch of a
 * project. On one in use the application stands still from then until the two new
 * ones are in its settings and a version built with them runs. Until slice 149 this
 * happened without a word, to whatever database a settings file named.
 *
 * Pure. The two addresses it makes are the one thing here that is secret, and
 * nothing in this file but `addressFor` ever holds one.
 */
export const APP_ROLES = ["app_runtime", "app_platform"] as const;

export type RolePasswordsArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "run"; readonly dryRun: boolean; readonly yes: boolean };

export function parseRolePasswordsArgs(argv: readonly string[]): RolePasswordsArgs {
  const parsed = parseOperatorArgs(argv, { values: [], switches: ["dry-run", "yes"] });
  return parsed.kind === "run" ? { kind: "run", dryRun: parsed.switches.has("dry-run"), yes: parsed.switches.has("yes") } : parsed;
}

export type RolesFound = {
  /** Those of the two that this database does not have yet. */
  readonly missing: readonly string[];
  /** Workspaces in it; null when this role is not shown them, and so cannot tell. */
  readonly workspaces: number | null;
  /** Connections of the application that are open now, to whichever database of this server. */
  readonly connections: number;
  /** Those of them that are to another database than this one. */
  readonly elsewhere: number;
};

/** Why there is nothing to give a password to, or null. */
export const refuseRoles = ({ missing }: RolesFound): string | null =>
  missing.length === 0
    ? null
    : `this database does not have ${missing.join(" and ")} yet. First \`pnpm exec prisma migrate deploy\`, which makes both.`;

const some = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

/** An empty one has nobody in it: what is open there is a script's own, which Neon's pooler keeps for some minutes. */
const nobodys = ({ workspaces, elsewhere }: RolesFound): boolean => workspaces === 0 && elsewhere === 0;

/** A password is its server's and an address one database's: Fortleva would come back on the wrong one. */
const BESIDE = [
  "Does Fortleva run on another database on this server? Then do not go on: the addresses it has are dead too,",
  "and the two shown here open this database and no other.",
] as const;

/** What the operator reads before the "yes". */
export function beforeNewPasswords(found: RolesFound): string[] {
  const { workspaces, connections, elsewhere } = found;
  if (connections > 0 && !nobodys(found)) {
    const others = elsewhere === 0 ? "" : `, ${elsewhere === connections ? "all" : elsewhere} of them to another database on this server`;
    return [
      `THIS IS IN USE: ${some(connections, "connection", "connections")} of the application open now${others}.`,
      "(Does Fortleva not run on it yet? Then a script was run on it a few minutes ago: Neon keeps those open for a while.)",
      "The two addresses are dead the moment this is done. Fortleva stands still from then until both new ones",
      "are in Vercel's settings and a version built with them is promoted: ten minutes, when all goes well.",
      ...BESIDE,
    ];
  }
  if (workspaces === 0) {
    return [
      "It is empty and nobody is using it. The application's two roles get their passwords.",
      "Addresses that were shown for it before are dead from then on.",
      ...BESIDE,
    ];
  }
  return [
    `${workspaces === null ? "What it holds cannot be seen from here" : `It holds ${some(workspaces, "workspace", "workspaces")}`}, and nobody is using it at this moment.`,
    "If Fortleva runs on it, it stands still from the moment this is done until both new addresses are in",
    "Vercel's settings and a version built with them is promoted.",
    ...BESIDE,
  ];
}

/** Before the two addresses, which are the script's to show. */
export const SHOWN_ONCE = [
  "Done. They are shown only this once: save both NOW, in the password manager's note (RUNBOOK §11 step 3).",
  "Those of a trial go into this window, and nowhere else.",
] as const;

/** And after them: `found` is what stood there before, `trouble` why the database let one of them not in. */
export function afterNewPasswords(found: RolesFound, trouble: string | null): string[] {
  const vercel = "both into Vercel (Settings, Environment Variables), then Redeploy, then Promote.";
  return [
    trouble === null
      ? "Tried: both of them open the database."
      : `NOT TRIED OUT YET: the database did not let both of them in within half a minute (${trouble}). They are the right ones all the same. Wait a little before you use them.`,
    ...(nobodys(found)
      ? []
      : [
          "Is this a trial, or was it brought back from a backup just now? Go on as RUNBOOK §4 says: nothing goes into Vercel yet.",
          `Does Fortleva run on it? Now, at once: ${vercel}`,
        ]),
    ...(found.connections > 0 && !nobodys(found)
      ? [
          "Did somebody else have the old ones? Then Neon as well: Postgres database, Computes, its menu, Restart compute.",
          "A connection that is open already stays open until then.",
        ]
      : []),
  ];
}

/**
 * The address the application is to sign in with: the owner's with another role
 * and password in it, and on Neon through the pooled host, which is made for many
 * short connections.
 */
export function addressFor(owner: string, role: string, password: string): string {
  const url = new URL(owner);
  url.hostname = url.hostname.replace(/^(ep-[^.]+?)(?:-pooler)?\./, "$1-pooler.");
  url.username = role;
  url.password = password;
  return url.toString();
}

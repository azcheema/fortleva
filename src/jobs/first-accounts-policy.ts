import { z } from "zod";

import { normalized } from "@/lib/unicode";
import { WORKSPACE_NAME_MAX, workspaceNameOf, type ToggleableModule } from "@/preferences/config";

import { parseOperatorArgs, pipedLines } from "./operator-cli";
import { normaliseOpsAddress, OPS_RESET_REFUSAL_TEXT, refuseOpsPassword } from "./reset-ops-password-policy";

/**
 * THE FIRST TWO ACCOUNTS OF A NEW DEPLOYMENT, as pure rules (C118; RUNBOOK §11).
 * `./first-accounts` writes them; this says what they are and what is refused.
 *
 * **TWO, NEVER ONE.** An ordinary owner for the daily work, and an operator for
 * the console. One account for both could not be let back in: the app mails no
 * new password to anybody who may open the console, and no colleague can reset
 * such a person's two-factor, because what opens the one opens the other. An
 * owner without that power is let in by mail, by a second owner, or by the
 * operator's scripts.
 *
 * **IT STARTS WITH ONLY WHAT IS FOR THE AGENCY ITSELF.** Everything that reaches
 * a client is switched off, one click each to switch on again in Settings →
 * Preferences: nothing is drafted, numbered or offered to a client before
 * somebody has decided that clients come in.
 */
export const QUIET_START: readonly ToggleableModule[] = ["invoicing", "contracts", "reports", "portal"];

/** Their names on the settings page, for the operator who will look for them there. */
export const QUIET_START_NAMES = "Invoicing, Contracts, Reports, Client portal";

export type FirstAccountsInput = {
  /** The address of the person who runs the agency: their daily account. */
  readonly owner: string;
  /** The address of the console's account. */
  readonly operator: string;
  readonly name: string;
  readonly workspace: string;
};

export type FirstPasswords = { readonly owner: string; readonly operator: string };

/** `Naxdor Webbyrå` → `naxdor-webbyra`: the workspace's name in the logs, which nobody types. */
export const workspaceSlug = (workspace: string): string =>
  normalized(workspace, "NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .join("-");

/** The sign-in's own rule for an address (`@/clients/contact-address`): another could be made, and never used. */
const address = z.email().max(254);
const NAME_MAX = 80;

/**
 * How one mailbox holds both, and why the word after the + is a secret of a sort:
 * this repository is public, and an address anybody can guess is one anybody can
 * try passwords on.
 */
export const TWO_ADDRESSES =
  "One mailbox can hold both, if your mail provider delivers a +name: you@… for the daily work, and you+word@… for the console, " +
  "with a word of your own that stands nowhere public";

/** Trimmed, and the addresses as they are stored. */
export const tidyFirstAccounts = (input: FirstAccountsInput): FirstAccountsInput => ({
  owner: normaliseOpsAddress(input.owner),
  operator: normaliseOpsAddress(input.operator),
  name: input.name.trim(),
  // Its clients read it, so it is held to what Settings holds it to; one that is none is refused below.
  workspace: workspaceNameOf(input.workspace) ?? input.workspace.trim(),
});

/** Why these accounts cannot be made, or null. Takes what `tidyFirstAccounts` returns. */
export function refuseFirstAccounts(input: FirstAccountsInput): string | null {
  if (!address.safeParse(input.owner).success) return "--owner is not an address anybody could sign in with.";
  if (!address.safeParse(input.operator).success) return "--operator is not an address anybody could sign in with.";
  if (input.owner === input.operator) {
    return (
      "--owner and --operator are the same address. They are two accounts, so that each can be opened again when it is lost. " +
      `${TWO_ADDRESSES}.`
    );
  }
  if (input.name === "" || input.name.length > NAME_MAX) return `--name must be 1 to ${NAME_MAX} characters.`;
  if (workspaceNameOf(input.workspace) === null || workspaceSlug(input.workspace) === "") {
    return `--workspace must be 1 to ${WORKSPACE_NAME_MAX} characters, with a letter or a digit among them, and no address.`;
  }
  return null;
}

/** Why these passwords cannot be set, or null. Never echoes one. */
export function refuseFirstPasswords(input: FirstAccountsInput, passwords: FirstPasswords): string | null {
  for (const which of ["owner", "operator"] as const) {
    const refusal = refuseOpsPassword(input[which], passwords[which]);
    if (refusal) return `the password for --${which}: ${OPS_RESET_REFUSAL_TEXT[refusal]}`;
  }
  if (passwords.owner === passwords.operator) {
    return "the two accounts have the same password. Give the console one of its own.";
  }
  return null;
}

/**
 * ONLY A DATABASE NOBODY HAS USED. This makes somebody who can open the
 * console, so it must never be a way in for whoever holds a running
 * deployment's connection string and a spare minute, nor a way to make a
 * second, empty workspace by accident.
 */
export function refuseUsedDatabase(found: {
  readonly users: number;
  readonly workspaces: number;
  /** Codes in the list of permissions, and how many the product has. */
  readonly permissions: number;
  readonly permissionsNeeded: number;
}): string | null {
  if (found.users > 0 || found.workspaces > 0) {
    return (
      `this database is in use (accounts: ${found.users}, workspaces: ${found.workspaces}). The first accounts are made once. ` +
      "To get back into one that is lost, see RUNBOOK §8. If nothing of yours is in it yet (an address was mistyped, or a stranger " +
      "signed up first), make a new project with an empty database and begin again there: RUNBOOK §11, steps 8 and 9."
    );
  }
  if (found.permissions < found.permissionsNeeded) {
    return (
      `the list of permissions is not whole (${found.permissions} of ${found.permissionsNeeded}), and an owner made now could not do everything. ` +
      "Run `pnpm exec prisma db seed` with this database's DIRECT_URL set in the window, then this again (RUNBOOK §11 step 9)."
    );
  }
  return null;
}

export type FirstAccountsArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "run"; readonly input: FirstAccountsInput; readonly dryRun: boolean };

export function parseFirstAccountsArgs(argv: readonly string[]): FirstAccountsArgs {
  const parsed = parseOperatorArgs(argv, {
    values: ["owner", "operator", "name", "workspace"],
    switches: ["dry-run"],
  });
  if (parsed.kind !== "run") return parsed;
  const { owner, operator, name, workspace } = parsed.values;
  if (owner === undefined || operator === undefined || name === undefined || workspace === undefined) {
    return { kind: "error", message: "--owner, --operator, --name and --workspace are all required." };
  }
  const input = tidyFirstAccounts({ owner, operator, name, workspace });
  const refusal = refuseFirstAccounts(input);
  if (refusal) return { kind: "error", message: refusal };
  return { kind: "run", input, dryRun: parsed.switches.has("dry-run") };
}

/**
 * A pipe brings both passwords, the owner's on the first line and the
 * console's on the second. Anything else is null, and never a guess at which
 * was meant.
 */
export function passwordsFromPipedStdin(raw: string): FirstPasswords | null {
  const lines = pipedLines(raw);
  const [owner, operator] = lines;
  return lines.length === 2 && owner !== undefined && operator !== undefined ? { owner, operator } : null;
}

export type FirstAccountsOutcome = { readonly ok: true } | { readonly ok: false; readonly refusal: string };

/** What is made, for the operator to read before a password is asked for: a mistyped address is found here. */
export const describeFirstAccounts = ({ owner, operator, name, workspace }: FirstAccountsInput): string[] => [
  `  workspace:        ${workspace}`,
  `  daily account:    ${owner} (${name}, owner of the workspace)`,
  `  console account:  ${operator} (${name}, member of no workspace)`,
  `  switched off:     ${QUIET_START_NAMES}`,
];

/** What the operator does next. */
export const afterFirstAccounts = ({ owner, operator }: FirstAccountsInput): string[] => [
  "Made. Each password alone opens its account until two-factor is on it.",
  "As soon as the app is up, before anything else:",
  `  1. Sign in at /login on the app as ${owner}, open /account and set up two-factor.`,
  `  2. Sign in at /ops/login on the console as ${operator}. It asks you to set up two-factor there.`,
  "  3. Write the backup codes of both on paper, never into the password manager: it has the passwords (RUNBOOK §11, step 15).",
  "  4. Fill in the back of docs/recovery-sheet.html.",
  "What is switched off is in Settings → Workspace, for the day clients come in.",
];

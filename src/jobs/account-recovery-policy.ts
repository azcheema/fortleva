import { isLoopback } from "@/config/loopback";

import { forTerminal, parseOperatorArgs } from "./operator-cli";

/**
 * THE OPERATOR'S WAY BACK IN FOR ANOTHER PERSON, OR FOR THEMSELVES, as pure
 * rules (C118; RUNBOOK §8). Two scripts: `scripts/reset-two-factor.ts`, for an
 * authenticator lost together with its backup codes, and
 * `scripts/new-password-link.ts`, for a forgotten password while no mail goes
 * out. `./account-recovery` does the work.
 *
 * WHO IS ASKING IS THE WHOLE OF THE SAFETY, and it is the operator who has to
 * know. A phone that is lost proves nothing, whoever answers it: not the number
 * the operator has always had, and not a message from it. That is why the words
 * below name what does count, on the terminal as on paper.
 */
export const BE_SURE_WHO_ASKS = [
  "Be sure that it is they who ask: in person, on a video call, or through somebody who knows them.",
  "Never by a mail or a chat message, and never by the number of the phone that is lost: whoever has it may be asking.",
] as const;

/** Who the account belongs to: shown before anything is done, and by it a mistyped address is found. */
export type FoundPerson = {
  readonly name: string;
  readonly email: string;
  /** May open the platform console. */
  readonly console: boolean;
  /** Asked for a code after the password. */
  readonly twoFactor: boolean;
  /** The workspaces they belong to. */
  readonly workspaces: readonly { readonly name: string; readonly suspended: boolean }[];
};

export type RecoveryRefusal = "no_such_user" | "no_two_factor" | "console_account" | "unconfirmed";

export const RECOVERY_REFUSAL_TEXT: Record<RecoveryRefusal, string> = {
  no_such_user: "no account has that address (the match is exact, on the lowercase address).",
  no_two_factor: "that account has no two-factor to remove: its password alone opens it already.",
  console_account:
    "that account opens the console, and its password is never set from a link. Use scripts/reset-ops-password.ts.",
  unconfirmed:
    "nobody has confirmed that address yet, and using the link would confirm it for whoever holds the link. " +
    "RUNBOOK §8 has what to do for a person who cannot finish signing up.",
};

export type RecoveryRequest = {
  readonly kind: "run";
  readonly email: string;
  readonly reason: string;
  readonly dryRun: boolean;
  /** Said on the command line, for where nobody can be asked. */
  readonly yes: boolean;
};
type NotRun = { readonly kind: "help" } | { readonly kind: "error"; readonly message: string };

const SWITCHES = ["dry-run", "yes"] as const;

const request = (
  values: { readonly email?: string; readonly reason?: string },
  switches: ReadonlySet<(typeof SWITCHES)[number]>,
): RecoveryRequest | NotRun => {
  const { email, reason } = values;
  if (!email?.includes("@")) return { kind: "error", message: "--email is required: the address the person signs in with." };
  if (!reason?.trim()) {
    return {
      kind: "error",
      message: "--reason is required: it is written to the audit trail. Say who asked, and how you knew it was them.",
    };
  }
  return { kind: "run", email, reason, dryRun: switches.has("dry-run"), yes: switches.has("yes") };
};

export function parseResetTwoFactorArgs(argv: readonly string[]): RecoveryRequest | NotRun {
  const parsed = parseOperatorArgs(argv, { values: ["email", "reason"], switches: SWITCHES });
  return parsed.kind === "run" ? request(parsed.values, parsed.switches) : parsed;
}

/**
 * The same, and the app's own address, which the link begins with. It is asked
 * for and never read from `.env.local`: that one names the developer's machine,
 * and the link would open nothing.
 */
export function parsePasswordLinkArgs(argv: readonly string[]): (RecoveryRequest & { readonly app: string }) | NotRun {
  const parsed = parseOperatorArgs(argv, { values: ["email", "reason", "app"], switches: SWITCHES });
  if (parsed.kind !== "run") return parsed;
  const app = appOrigin(parsed.values.app);
  if (app === null) {
    return { kind: "error", message: "--app is required: the app's own address and nothing after it, like https://app.example.com" };
  }
  const asked = request(parsed.values, parsed.switches);
  return asked.kind === "run" ? { ...asked, app } : asked;
}

/** `https://…` with nothing after the host; `http://` on this machine alone, or the link would cross the net in the open. */
function appOrigin(raw: string | undefined): string | null {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) return null;
    return url.href === `${url.origin}/` ? url.origin : null;
  } catch {
    return null;
  }
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Who this is about. A name is what its owner typed, so it goes through `forTerminal`. */
export const describePerson = (person: FoundPerson): string[] => [
  `  ${forTerminal(person.name)}, ${forTerminal(person.email)}`,
  `  workspaces: ${person.workspaces.map((w) => `${forTerminal(w.name)}${w.suspended ? " (suspended)" : ""}`).join(", ") || "none"}`,
  ...(person.console ? ["  opens the console: yes"] : []),
];

/** Said before two-factor is removed. */
export const beforeTwoFactorReset = (person: FoundPerson, signIns: number, links: number): string[] => [
  "This removes two-factor from the account of",
  ...describePerson(person),
  `and signs them out everywhere (${count(signIns, "sign-in", "sign-ins")}). Their password stays as it is.`,
  ...(links > 0
    ? [
        `It also ends ${count(links, "link", "links")} to a new password that nobody has used. If they have forgotten the password too,`,
        "let them choose a new one FIRST, and do this afterwards.",
      ]
    : []),
  ...BE_SURE_WHO_ASKS,
  "If somebody else may know the password, change that FIRST: until two-factor is set up again it opens the account alone.",
];

/** And after it. */
export const afterTwoFactorReset = (person: FoundPerson, signIns: number): string[] => [
  `Two-factor is removed from ${forTerminal(person.email)}, and ${count(signIns, "sign-in is", "sign-ins are")} ended.`,
  "The password alone opens this account until two-factor is set up again. They should do that NOW:",
  ...(person.workspaces.length > 0 || !person.console ? ["  sign in at /login on the app, open /account, set up two-factor"] : []),
  ...(person.console ? ["  sign in at /ops/login on the console, which asks for it"] : []),
  "No mail went out about this. Tell them yourself.",
];

/** Said before a link is made. */
export const beforePasswordLink = (person: FoundPerson, minutes: number): string[] => [
  "This makes a link for choosing a new password for",
  ...describePerson(person),
  `It works once, for ${minutes} minutes, for whoever holds it. Nothing about the account changes until it is used,`,
  "but any link made or mailed before it stops working.",
  ...(person.twoFactor ? [] : ["THIS ACCOUNT HAS NO TWO-FACTOR: whoever uses the link is in it at once."]),
  ...BE_SURE_WHO_ASKS,
];

/** And after it: the one place the link is ever shown. */
export const afterPasswordLink = (link: string, minutes: number, person: FoundPerson): string[] => [
  "",
  link,
  "",
  `Open it within ${minutes} minutes. It is shown only this once. Give it to them where you know it is they:`,
  "not in a mail, not in a chat that others read, and never to the phone that is lost.",
  person.twoFactor
    ? "Using it signs the account out everywhere. Two-factor stays as it was, and is asked for at the next sign-in."
    : "Using it signs the account out everywhere, and whoever uses it is in: there is no two-factor to ask for.",
];

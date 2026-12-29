import { MEMBER_MIN_PASSWORD_LENGTH } from "@/auth/recovery-policy";

import { parseOperatorArgs } from "./operator-cli";

/**
 * THE OPERATOR'S CONSOLE-PASSWORD RESET, AS PURE POLICY (OPEN_QUESTIONS C30e).
 *
 * Why the script exists at all: slice 58 closed the console's reset endpoints,
 * and C30 makes the member plane's reset DECLINE anybody with a `platformRole`
 * — one `account` row serves both planes, so a mailbox must never be able to
 * set the console password. A forgotten ops password therefore has exactly one
 * remedy, `scripts/reset-ops-password.ts`, run by the operator against
 * production, and everything that script decides lives here.
 *
 * Split from `./reset-ops-password` (the writer) for `./platform-gate`'s
 * reason: the writer reaches `@/db`, whose client throws at import without a
 * connection string, and CI's unit job runs before any database exists. What
 * is refused, how a password is read and what the operator is told are the
 * interesting parts, so they are the parts testable with nothing running.
 * Imports only `@/auth/recovery-policy` and `./operator-cli`, which import
 * nothing.
 */

/**
 * The longest password the product ever SETS: Better Auth's default
 * `maxPasswordLength`, which neither instance overrides and which sign-up,
 * `/account`, the reset and (since 1.7) sign-in all enforce, so a longer one
 * would open nothing.
 */
export const OPS_PASSWORD_MAX_LENGTH = 128;

/** Every reason the reset refuses, in the order they are checked. */
export const OPS_RESET_REFUSALS = [
  "reason_missing",
  "password_too_short",
  "password_too_long",
  "password_has_control_characters",
  "password_is_address",
  "no_such_user",
  "not_superadmin",
  "unverified",
] as const;

export type OpsResetRefusal = (typeof OPS_RESET_REFUSALS)[number];

/**
 * What the job reports. NEVER the password, its hash, or a token: the CLI
 * prints this, and the dbtest pins that its serialisation contains neither.
 * Where it was only asked (`done: false`) the counts are what WOULD be ended.
 */
export type OpsResetOutcome =
  | { readonly ok: false; readonly refusal: OpsResetRefusal }
  | {
      readonly ok: true;
      readonly done: boolean;
      readonly userId: string;
      readonly email: string;
      /** `created` when the account had no credential row (Better Auth's `/reset-password` does the same). */
      readonly credential: "replaced" | "created";
      readonly sessionsEnded: number;
      readonly challengesCancelled: number;
      readonly resetLinksRevoked: number;
      readonly secondFactorEnrolled: boolean;
    };

/** Addresses are stored lowercase (Better Auth normalises at write) and matched exactly. */
export const normaliseOpsAddress = (raw: string): string => raw.trim().toLowerCase();

/**
 * A character no sign-in form can type: C0 controls (line breaks and tabs
 * included) and DEL. A browser's password input strips line breaks from its
 * value, so a password that contains one — two lines piped in where one was
 * meant — would be set and then match nothing anybody can enter.
 */
const isControl = (ch: string): boolean => {
  const code = ch.codePointAt(0) ?? 0;
  return code < 32 || code === 127;
};
/** What is put where a pipe brought bytes that are no letter. Set as a password it would match nothing its owner types. */
const LOST = 0xfffd;

/** A password an operator's script may set for `email`, or why not (`./first-accounts` asks this too). */
export type OpsPasswordRefusal = Extract<OpsResetRefusal, `password_${string}`>;
export function refuseOpsPassword(email: string, password: string): OpsPasswordRefusal | null {
  // `.length` in UTF-16 code units, exactly as Better Auth counts, so the
  // floor here is the floor `/account` will apply to the next change.
  if (password.length < MEMBER_MIN_PASSWORD_LENGTH) return "password_too_short";
  if (password.length > OPS_PASSWORD_MAX_LENGTH) return "password_too_long";
  if (Array.from(password).some((ch) => isControl(ch) || ch.codePointAt(0) === LOST)) return "password_has_control_characters";
  if (password.trim().toLowerCase() === normaliseOpsAddress(email)) return "password_is_address";
  return null;
}

/** The refusals that need no database: checked before anything connects or hashes. */
export function refuseOpsResetInput(input: {
  readonly email: string;
  readonly password: string | null;
  readonly reason: string;
}): OpsResetRefusal | null {
  if (input.reason.trim() === "") return "reason_missing";
  return input.password === null ? null : refuseOpsPassword(input.email, input.password);
}

/**
 * The refusals about the ACCOUNT, checked inside the writing transaction
 * against the row it has locked — a check made earlier would be a check of a
 * row that may since have changed.
 *
 *  - **`platformRole` must be exactly `"SUPERADMIN"`**, the console gate's own
 *    test (`./platform-gate`, `src/auth/platform-gate.ts`). Anything else is
 *    either a member — whose password is theirs to reset by mail, and which an
 *    operator must never be able to set silently — or an unknown role this
 *    script was not written for. Absent, null and `undefined` all refuse.
 *  - **The address must be confirmed**: the console signs nobody in whose
 *    address is not (`requireEmailVerification`), so a password set on such an
 *    account opens nothing, and the operator would believe it had.
 */
export function refuseOpsResetTarget(
  user: { readonly platformRole?: string | null; readonly emailVerified?: boolean | null } | null,
): OpsResetRefusal | null {
  if (!user) return "no_such_user";
  if (user.platformRole !== "SUPERADMIN") return "not_superadmin";
  if (user.emailVerified !== true) return "unverified";
  return null;
}

/** The whole matrix, input first — what the job applies, as one function the tests can drive. */
export function refuseOpsReset(
  input: { readonly email: string; readonly password: string | null; readonly reason: string },
  user: { readonly platformRole?: string | null; readonly emailVerified?: boolean | null } | null,
): OpsResetRefusal | null {
  return refuseOpsResetInput(input) ?? refuseOpsResetTarget(user);
}

/** What the operator reads for each refusal. Never echoes the password. */
export const OPS_RESET_REFUSAL_TEXT: Record<OpsResetRefusal, string> = {
  reason_missing:
    "--reason is blank. It goes into the audit trail: say why, in words a later reader will understand.",
  password_too_short: `the new password is shorter than ${MEMBER_MIN_PASSWORD_LENGTH} characters — the floor /account and the member reset apply.`,
  password_too_long: `the new password is longer than ${OPS_PASSWORD_MAX_LENGTH} characters, the most the product ever sets; /account could never change it later.`,
  password_has_control_characters:
    "the new password contains a line break, a tab or another character that no sign-in form can type, or a letter that was lost on its way through a pipe (ö, é). Type it at the prompt, or check that exactly one line went in.",
  password_is_address: "the new password is the account's own address.",
  no_such_user: "no account has that address (the match is exact, on the lowercase address).",
  not_superadmin:
    "that account is not a console principal (platform role SUPERADMIN). This script only resets the console password; a member resets their own at /reset-password on the app.",
  unverified:
    "that account's address is not confirmed, and the console signs nobody in until it is — a password set here would open nothing.",
};

/**
 * A new password piped in: the whole of stdin, less EXACTLY ONE trailing line
 * break (`\n` or `\r\n` — `echo`, a here-string, PowerShell's pipe) and a
 * leading byte-order mark (PowerShell can add one). Nothing else is trimmed:
 * spaces are legitimate characters, and a SECOND line break is left for
 * `password_has_control_characters` to refuse rather than silently dropped.
 */
export function passwordFromPipedStdin(raw: string): string {
  const text = raw.codePointAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  if (text.endsWith("\n")) return text.slice(0, -1);
  return text;
}

export type KeystrokeState = {
  readonly value: string;
  readonly outcome: "typing" | "entered" | "aborted";
};

/**
 * One chunk of raw-mode terminal input applied to a hidden prompt's value —
 * the prompt's whole behaviour, so the prompt itself is only plumbing.
 *
 *  - Enter (CR or LF) finishes; anything after it in the same chunk (a paste
 *    that ended in a line break and carried on) is ignored.
 *  - Ctrl+C aborts; so does Ctrl+D on an empty line.
 *  - Backspace (BS on Windows, DEL elsewhere) removes one character — a whole
 *    code point, never half a surrogate pair. Ctrl+U clears the line.
 *  - An escape sequence (arrow keys, Home, function keys) arrives as one chunk
 *    beginning with ESC; none of it is the password, so all of it is dropped.
 *  - Any other control character is dropped: none can be typed at sign-in.
 */
export function applyKeystrokes(value: string, chunk: string): KeystrokeState {
  if (chunk.codePointAt(0) === 27) return { value, outcome: "typing" };
  let chars = Array.from(value);
  for (const ch of chunk) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 13 || code === 10) return { value: chars.join(""), outcome: "entered" };
    if (code === 3) return { value: "", outcome: "aborted" };
    if (code === 4) {
      if (chars.length === 0) return { value: "", outcome: "aborted" };
      continue;
    }
    if (code === 8 || code === 127) {
      chars.pop();
      continue;
    }
    if (code === 21) {
      chars = [];
      continue;
    }
    if (isControl(ch)) continue;
    chars.push(ch);
  }
  return { value: chars.join(""), outcome: "typing" };
}

export type OpsResetArgs =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly email: string; readonly reason: string; readonly dryRun: boolean; readonly yes: boolean }
  | { readonly kind: "error"; readonly message: string };

/** The command line: `--email <addr> --reason "<why>" [--dry-run] [--yes]`, `--help` (`./operator-cli` has the rules). */
export function parseResetOpsArgs(argv: readonly string[]): OpsResetArgs {
  const parsed = parseOperatorArgs(argv, { values: ["email", "reason"], switches: ["dry-run", "yes"] });
  if (parsed.kind !== "run") return parsed;
  const { email, reason } = parsed.values;
  if (email === undefined || !email.includes("@")) {
    return { kind: "error", message: "--email is required, and must be the console account's address." };
  }
  if (reason === undefined || reason.trim() === "") {
    return { kind: "error", message: "--reason is required: it is written to the audit trail." };
  }
  return { kind: "run", email, reason, dryRun: parsed.switches.has("dry-run"), yes: parsed.switches.has("yes") };
}

/**
 * The report the CLI prints — built from the outcome, which carries no secret,
 * so nothing this returns can either. The unenrolled warning is the line that
 * matters most: until a factor is verified, the console opens with the
 * password alone (SECURITY.md §3.5, the bounded window).
 */
export function formatOpsResetOutcome(outcome: OpsResetOutcome): string[] {
  if (!outcome.ok) return [`refused: ${OPS_RESET_REFUSAL_TEXT[outcome.refusal]}`];
  const created = outcome.credential === "created";
  const lines = !outcome.done
    ? [
        `This sets a new password for the console account ${outcome.email}, and would:`,
        `  end sessions (console and app):   ${outcome.sessionsEnded}`,
        `  cancel sign-ins awaiting a code:  ${outcome.challengesCancelled}`,
        `  cancel reset links:               ${outcome.resetLinksRevoked}`,
        `  credential:                       ${created ? "create one (there is none)" : "replace it"}`,
      ]
    : [
        `The console password of ${outcome.email} is reset.`,
        `  sessions ended (console and app): ${outcome.sessionsEnded}`,
        `  sign-ins awaiting a code, ended:  ${outcome.challengesCancelled}`,
        `  reset links cancelled:            ${outcome.resetLinksRevoked}`,
        `  credential:                       ${created ? "created (there was none)" : "replaced"}`,
      ];
  if (outcome.secondFactorEnrolled) {
    lines.push("  second factor: enrolled, and untouched — the console will ask for a code as before.");
  } else {
    lines.push(
      "  second factor: NOT ENROLLED. Until one is, the password alone opens the console.",
      outcome.done
        ? "  Sign in at /ops/login NOW and enrol an authenticator on the page it shows you."
        : "  After the reset, sign in at /ops/login at once and enrol an authenticator there.",
    );
  }
  lines.push("This is also the password for /login on the app: one credential serves both planes.");
  return lines;
}

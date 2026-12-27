/**
 * WHAT THE OPERATOR'S SCRIPTS HAVE IN COMMON (RUNBOOK §8 and §11), as pure
 * rules: how their command line is read, and which database they are about to
 * write to. `scripts/operator-terminal.ts` is the half that talks to the
 * terminal. What the first of them learned holds for all of them:
 *
 *  - **A password is never an argument.** What is typed after a command lands in
 *    the shell's history (bash, PowerShell's PSReadLine file) and in every
 *    process listing for as long as the script runs, readable by any account on
 *    the machine. So anything that looks like a password flag is refused, before
 *    `--help` and wherever it sits.
 *  - **An unknown argument fails, and is never echoed:** the one most likely to
 *    be unknown is a password somebody typed as a positional.
 *  - **The database is the one the WINDOW names, both its addresses, and never
 *    one out of a file.** They read `.env.local` until the papers' review: with
 *    nothing set, a command typed off the recovery sheet worked on the
 *    developer's database, showed a familiar account, took the "yes" and said it
 *    was done, while production still asked for the code.
 */
import { isLoopback } from "../config/loopback";

export const PASSWORD_ARGUMENT_REFUSED =
  "a password on the command line is refused: it lands in your shell history and in every process listing while this runs. " +
  "Let the script prompt for it, or pipe it on stdin. If you already typed a real one there, do not use it — choose another.";

/** Anything that looks like a password flag, with or without `=value`. */
const PASSWORD_FLAG = /^-{1,2}(?:p|pw|pwd|pass|passwd|password|new-password|newpassword|secret)(?:=|$)/i;

export type OperatorArgs<V extends string, S extends string> =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "run";
      readonly values: Readonly<Partial<Record<V, string>>>;
      readonly switches: ReadonlySet<S>;
    };

/**
 * `--name value` or `--name=value` for each of `values`, `--name` for each of
 * `switches`, and `--help`, which is also the answer to nothing at all from a
 * script that has to be told something.
 */
export function parseOperatorArgs<V extends string, S extends string>(
  argv: readonly string[],
  known: { readonly values: readonly V[]; readonly switches: readonly S[] },
): OperatorArgs<V, S> {
  if (argv.some((arg) => PASSWORD_FLAG.test(arg))) return { kind: "error", message: PASSWORD_ARGUMENT_REFUSED };
  if (argv.includes("--help") || argv.includes("-h")) return { kind: "help" };
  if (argv.length === 0 && known.values.length > 0) return { kind: "help" };

  const values: Partial<Record<V, string>> = {};
  const switches = new Set<S>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const name = known.values.find((v) => flag === `--${v}`);
    if (name !== undefined) {
      const value = inline ?? argv[i + 1];
      if (inline === undefined) i += 1;
      if (value === undefined || (inline === undefined && value.startsWith("--"))) {
        return { kind: "error", message: `${flag} needs a value.` };
      }
      if (values[name] !== undefined) return { kind: "error", message: `${flag} is given twice.` };
      values[name] = value;
      continue;
    }
    const toggle = known.switches.find((s) => arg === `--${s}`);
    if (toggle !== undefined) {
      switches.add(toggle);
      continue;
    }
    const takes = [...known.values, ...known.switches].map((k) => `--${k}`).join(", ");
    return {
      kind: "error",
      message:
        `argument ${i + 1} is not one this script takes (${takes}, --help). ` +
        "If it was a password, it is now in your shell history — do not use it.",
    };
  }
  return { kind: "run", values, switches };
}

/**
 * What somebody else typed (a name, a workspace), as one line of the operator's
 * terminal: no line break to fake the next line of a report with, no sequence a
 * terminal obeys, and an end. `/account` and the auth API let a person set their
 * own name.
 */
export function forTerminal(text: string): string {
  const characters = Array.from(text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, "?"));
  return characters.length > 80 ? `${characters.slice(0, 80).join("")}…` : characters.join("");
}

/**
 * What a pipe brought, line by line: without the byte-order mark PowerShell can
 * put first, whichever the line breaks are, and nothing after the last of them.
 */
export function pipedLines(raw: string): string[] {
  const text = raw.codePointAt(0) === 0xfeff ? raw.slice(1) : raw;
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export type OperatorTarget =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly message: string };

/**
 * Host and database of a connection string, or null. Neon's pooled host is the
 * same database as its plain one, and a port that is not written is 5432.
 */
const databaseIn = (raw: string): { name: string; same: string } | null => {
  try {
    const url = new URL(raw);
    if (url.hostname === "" || url.pathname.length < 2) return null;
    const host = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
    return { name: `${url.host}${url.pathname}`, same: `${host}:${url.port || "5432"}${url.pathname}` };
  } catch {
    return null;
  }
};

const ADDRESSES = ["DATABASE_URL", "PLATFORM_DATABASE_URL"] as const;

/** The database this window names — never the credentials that stand in the same string. */
export function operatorTarget(env: Readonly<Record<string, string | undefined>>): OperatorTarget {
  const refused = (message: string): OperatorTarget => ({ ok: false, message });
  const missing = ADDRESSES.filter((name) => !env[name]);
  if (missing.length > 0) {
    return refused(
      `this window does not say which database: ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not set in it. ` +
        "Set both first, each between single quotes: docs/recovery-sheet.html, or RUNBOOK §8, shows how.",
    );
  }
  const [app, platform] = ADDRESSES.map((name) => databaseIn(env[name]!));
  const wrong = [app, platform].indexOf(null);
  if (wrong !== -1) {
    return refused(`${ADDRESSES[wrong]} is not a database address: it begins with postgresql:// and has no quotes of its own.`);
  }
  if (app!.same !== platform!.same) {
    return refused("DATABASE_URL and PLATFORM_DATABASE_URL name two different databases. Take both from the same place.");
  }
  // The owner's address stands beside them while a database is filled or brought
  // back. One of another database: a trial's and production's in the same window.
  const owner = env["DIRECT_URL"];
  if (owner && databaseIn(owner)?.same !== app!.same) {
    return refused(
      "DIRECT_URL in this window is not the same database as the other two, so one of them is left over from something else. " +
        "Open a new window, and set in it only the one you mean.",
    );
  }
  return { ok: true, name: platform!.name };
}

/**
 * The same for the two scripts that work as the database's OWNER, where the
 * application's own two addresses do not exist yet or are about to end
 * (`restore-backup`, `set-role-passwords`).
 */
export function ownerTarget(env: Readonly<Record<string, string | undefined>>): OperatorTarget {
  const raw = env["DIRECT_URL"];
  if (!raw) {
    return {
      ok: false,
      message:
        "this window does not say which database: DIRECT_URL is not set in it. Set it to the address of that database's owner, between single quotes (RUNBOOK §4 and §11).",
    };
  }
  const database = databaseIn(raw);
  if (database === null) return { ok: false, message: "DIRECT_URL is not a database address: it begins with postgresql:// and has no quotes of its own." };
  return new URL(raw).username === ""
    ? { ok: false, message: "DIRECT_URL does not say as whom to sign in. Take the whole address of the database's owner: at Neon, Connect shows it." }
    : { ok: true, name: database.name };
}

/**
 * For the scripts that make people up (`seed-naxdor`, `create-test-member`):
 * only the development database, which is the one `.env.local` names. Going live
 * means setting production's addresses in a window, and those win over the file
 * for whatever is started there next. So a window that names a database of its
 * own is refused, whichever it is; asked BEFORE the files are read. The rule of
 * every other script, turned round.
 */
export function refuseDatabaseOfTheWindow(env: Readonly<Record<string, string | undefined>>): string | null {
  const named = ADDRESSES.filter((name) => env[name]);
  return named.length === 0
    ? null
    : `this is only for the development database, the one in .env.local, and this window names a database itself (${named.join(", ")}). Open a new window.`;
}

const onThisComputer = (address: string): boolean => {
  try {
    return isLoopback(new URL(address).hostname);
  } catch {
    return false;
  }
};

/**
 * For the test suites, which make workspaces up, delete them again and sweep up
 * after older runs: a database on this computer, or `.env.local`'s. A window that
 * names any other is refused, the owner's address like the other two: it is what a
 * window looks like when somebody has just gone live in it. Asked BEFORE the files
 * are read. `TESTS_MAY_WRITE_HERE=1` is how `neon-smoke.yml` means the database it
 * names, and how a suite tells the programs it starts, which inherit the file's
 * addresses, that the question has been asked (`e2e/fixtures/test-env.ts`).
 */
export function refuseDatabaseForTests(env: Readonly<Record<string, string | undefined>>): string | null {
  if (env["TESTS_MAY_WRITE_HERE"] === "1") return null;
  const elsewhere = [...ADDRESSES, "DIRECT_URL"].filter((name) => env[name] && !onThisComputer(env[name]));
  return elsewhere.length === 0
    ? null
    : "the tests make workspaces up and delete them again, so they run on the development database, the one in .env.local, " +
        `or on one on this computer. This window names another (${elsewhere.join(", ")}). Open a new window.`;
}

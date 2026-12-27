// reset-ops-password — THE OPERATOR'S REMEDY FOR A FORGOTTEN CONSOLE PASSWORD
// (OPEN_QUESTIONS C30e; RUNBOOK §8, "A forgotten ops password").
//
// WHY A SCRIPT. The console serves no password reset (slice 58), and the
// member plane's reset DECLINES anybody with a platform role (C30): one
// `account` row serves both planes, so a mailbox must never be able to set the
// console password. That leaves exactly one remedy, and it is this — run by the
// operator, at a shell, with the production database's credentials.
//
//   pnpm exec tsx scripts/reset-ops-password.ts --email <address> --reason "<why>" [--dry-run] [--yes]
//   pnpm exec tsx scripts/reset-ops-password.ts --help
//
// RUN IT AS THE OPERATOR, AGAINST PRODUCTION: put production's DATABASE_URL and
// PLATFORM_DATABASE_URL in the window that runs it. No file is read for them. It
// prints the database it is about to write to; read it.
//
// It says whose account it is and asks for a "yes" before it asks for a password.
// THE NEW PASSWORD IS READ FROM STDIN, NEVER FROM ARGV. On a terminal it is
// asked for twice, without echo. Piped, it is the whole of stdin less one
// trailing line break, and `--yes` has to stand on the command line. A
// `--password` argument is REFUSED, and so is any argument this script does not
// know: argv lands in shell history and in every process listing.
//
// What it changes, in ONE transaction (`src/jobs/reset-ops-password.ts`): the
// credential; every session of the account on BOTH planes; its sign-ins
// waiting for a code; its reset links. Not the second factor, not trusted
// devices. One `platform.password_changed` audit row, actor SYSTEM, beside the
// seam's `platform.system_job` row carrying the reason. A refusal writes
// nothing; a look writes nothing but the seam's audit of its read.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE** (AGENTS.md: never create
// or reset credentials outside a throwaway fixture). Its behaviour is pinned by
// `src/jobs/reset-ops-password.dbtest.ts`, which provisions and tears down its
// own users; nothing else should ever need to execute it but the operator.
import {
  formatOpsResetOutcome,
  parseResetOpsArgs,
  passwordFromPipedStdin,
  type OpsResetOutcome,
} from "../src/jobs/reset-ops-password-policy";
import {
  announceTarget,
  goAhead,
  PIPED_NOTICE,
  promptNewPassword,
  readPipedStdin,
  runOperatorScript,
  withDatabase,
} from "./operator-terminal";

const SCRIPT = "reset-ops-password";

const HELP = `reset-ops-password — set a new console (ops) password for a SUPERADMIN

  --email   <address>   required: the console account's address
  --reason  "<why>"     required: written to the audit trail
  --dry-run             say whose account it is and what would end; change nothing
  --yes                 do not ask before going on
  --help

Make the new password in your password manager first, and save it there. It is
read from stdin, never from the command line:
  - on a terminal you are asked for it twice, and nothing is echoed;
  - piped, it is the whole input less one trailing line break, and takes --yes.
Windows PowerShell 5.1 re-encodes what it pipes to a program (non-ASCII
characters arrive as '?'), so type it at the prompt there instead. Git Bash's
default terminal (mintty) is not one input can be hidden on: run this from
PowerShell or Windows Terminal, or prefix the command with \`winpty\`.

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window. Every session of the account ends, on the console and the app; the
second factor is untouched. The new password is also the one for /login.
`;

/** The new password, or null when there is none to use (cancelled, or two entries that differ). */
async function readNewPassword(): Promise<string | null> {
  if (process.stdin.isTTY) return promptNewPassword(SCRIPT, "New console password");
  process.stderr.write(PIPED_NOTICE);
  return passwordFromPipedStdin(await readPipedStdin());
}

async function main(): Promise<number> {
  const parsed = parseResetOpsArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  if (!announceTarget(SCRIPT, parsed.dryRun ? "   (dry run)" : "")) return 1;

  // DYNAMIC, and after the window's addresses were found: `src/db/client` throws
  // at import without one.
  const { resetOpsPassword } = await import("../src/jobs/reset-ops-password");
  return withDatabase(async () => {
    const said = (outcome: OpsResetOutcome): boolean => {
      for (const line of formatOpsResetOutcome(outcome)) {
        if (outcome.ok) console.log(line);
        else console.error(`${SCRIPT}: ${line}`);
      }
      return outcome.ok;
    };
    const { email, reason } = parsed;
    // Whose account it is comes first: a password typed twice is no way to learn of a mistyped address.
    if (!said(await resetOpsPassword({ email, reason, password: null }))) return 1;
    if (parsed.dryRun) {
      console.log("DRY RUN — nothing was changed.");
      return 0;
    }
    if (!(await goAhead(SCRIPT, parsed.yes))) return 1;

    const newPassword = await readNewPassword();
    if (newPassword === null) {
      console.error(`${SCRIPT}: stopped — nothing was changed.`);
      return 1;
    }
    return said(await resetOpsPassword({ email, reason, password: newPassword })) ? 0 : 1;
  });
}

runOperatorScript(SCRIPT, main);

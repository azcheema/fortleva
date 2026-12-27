// reset-two-factor — AN AUTHENTICATOR LOST TOGETHER WITH ITS BACKUP CODES
// (C118; RUNBOOK §8). For whoever the app itself cannot help: a sole owner, the
// console's own account, a member of several workspaces.
//
//   pnpm exec tsx scripts/reset-two-factor.ts --email <address> --reason "<why>" [--dry-run] [--yes]
//   pnpm exec tsx scripts/reset-two-factor.ts --help
//
// It says whose account it is and asks for a "yes" first. What it does is
// `resetTwoFactor` (`src/jobs/account-recovery.ts`), in one audited transaction.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/account-recovery.dbtest.ts`.
import {
  afterTwoFactorReset,
  beforeTwoFactorReset,
  parseResetTwoFactorArgs,
  RECOVERY_REFUSAL_TEXT,
} from "../src/jobs/account-recovery-policy";
import { announceTarget, goAhead, runOperatorScript, withDatabase } from "./operator-terminal";

const SCRIPT = "reset-two-factor";

const HELP = `reset-two-factor — remove two-factor from an account whose authenticator and backup codes are lost

  --email   <address>   required: the address the person signs in with
  --reason  "<why>"     required, for the audit trail: who asked, and how you knew it was them
  --dry-run             say whose account it is and what would happen; change nothing
  --yes                 do not ask before doing it
  --help

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window. Everybody signed in as that person is signed out. The password alone
then opens the account until two-factor is set up again, so when the password is
forgotten too, or somebody else may know it, change that FIRST:
scripts/new-password-link.ts, or scripts/reset-ops-password.ts for the console's
account.
`;

async function main(): Promise<number> {
  const parsed = parseResetTwoFactorArgs(process.argv.slice(2));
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

  const { resetTwoFactor } = await import("../src/jobs/account-recovery");
  return withDatabase(async () => {
    const looked = await resetTwoFactor({ ...parsed, dryRun: true });
    if (!looked.ok) {
      console.error(`${SCRIPT}: refused: ${RECOVERY_REFUSAL_TEXT[looked.refusal]}`);
      return 1;
    }
    for (const line of beforeTwoFactorReset(looked.person, looked.signIns, looked.links)) console.log(line);
    if (parsed.dryRun) {
      console.log("DRY RUN — nothing was changed.");
      return 0;
    }
    if (!(await goAhead(SCRIPT, parsed.yes))) return 1;

    const done = await resetTwoFactor(parsed);
    if (!done.ok) {
      console.error(`${SCRIPT}: refused, and nothing was changed: ${RECOVERY_REFUSAL_TEXT[done.refusal]}`);
      return 1;
    }
    for (const line of afterTwoFactorReset(done.person, done.signIns)) console.log(line);
    return 0;
  });
}

runOperatorScript(SCRIPT, main);

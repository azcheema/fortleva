// new-password-link — A FORGOTTEN PASSWORD WHILE NO MAIL GOES OUT (C118;
// RUNBOOK §8). The link "Forgot your password?" would have mailed, shown here
// once instead. When mail works, that button is the way; the console's own
// account has `scripts/reset-ops-password.ts`.
//
//   pnpm exec tsx scripts/new-password-link.ts --email <address> --app <https://…> --reason "<why>" [--dry-run] [--yes]
//   pnpm exec tsx scripts/new-password-link.ts --help
//
// It says whose account it is and asks for a "yes" first. What it does is
// `makePasswordLink` (`src/jobs/account-recovery.ts`), in one audited transaction.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/account-recovery.dbtest.ts`.
import {
  afterPasswordLink,
  beforePasswordLink,
  parsePasswordLinkArgs,
  RECOVERY_REFUSAL_TEXT,
} from "../src/jobs/account-recovery-policy";
import { announceTarget, goAhead, runOperatorScript, withDatabase } from "./operator-terminal";

const SCRIPT = "new-password-link";

const HELP = `new-password-link — a link for choosing a new password, for when no mail goes out

  --email   <address>   required: the address the person signs in with
  --app     <address>   required: where the app is, like https://app.example.com
  --reason  "<why>"     required, for the audit trail: who asked, and how you knew it was them
  --dry-run             say whose account it is; make nothing
  --yes                 do not ask before making it
  --help

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window. The link works once, for an hour, and is shown only once.
`;

async function main(): Promise<number> {
  const parsed = parsePasswordLinkArgs(process.argv.slice(2));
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

  const { makePasswordLink, PASSWORD_LINK_MINUTES } = await import("../src/jobs/account-recovery");
  return withDatabase(async () => {
    const looked = await makePasswordLink({ ...parsed, dryRun: true });
    if (!looked.ok) {
      console.error(`${SCRIPT}: refused: ${RECOVERY_REFUSAL_TEXT[looked.refusal]}`);
      return 1;
    }
    for (const line of beforePasswordLink(looked.person, PASSWORD_LINK_MINUTES)) console.log(line);
    if (parsed.dryRun) {
      console.log("DRY RUN — nothing was made.");
      return 0;
    }
    if (!(await goAhead(SCRIPT, parsed.yes))) return 1;

    const made = await makePasswordLink(parsed);
    if (!made.ok) {
      console.error(`${SCRIPT}: refused, and nothing was made: ${RECOVERY_REFUSAL_TEXT[made.refusal]}`);
      return 1;
    }
    for (const line of afterPasswordLink(`${parsed.app}${made.path}`, PASSWORD_LINK_MINUTES, made.person)) console.log(line);
    return 0;
  });
}

runOperatorScript(SCRIPT, main);

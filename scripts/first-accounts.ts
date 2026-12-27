// first-accounts — THE FIRST TWO ACCOUNTS OF A NEW DEPLOYMENT, AND THE AGENCY'S
// WORKSPACE (C118; RUNBOOK §11). Run once, on a database nobody has used.
//
//   pnpm exec tsx scripts/first-accounts.ts --owner <address> --operator <address> \
//     --name "<your name>" --workspace "<your agency>" [--dry-run]
//   pnpm exec tsx scripts/first-accounts.ts --help
//
// WHY TWO: one account for the daily work and the console could not be let back
// in when it is lost (`src/jobs/first-accounts-policy.ts`). BOTH PASSWORDS ARE
// READ FROM STDIN, NEVER FROM ARGV, and nothing here prints or makes one: make
// them in the password manager first, so that they are saved before they work.
// It refuses a database that has any account or workspace in it.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE** (AGENTS.md: never create
// credentials outside a throwaway fixture). Its behaviour is pinned by
// `src/jobs/first-accounts.dbtest.ts`.
import {
  afterFirstAccounts,
  describeFirstAccounts,
  parseFirstAccountsArgs,
  passwordsFromPipedStdin,
  TWO_ADDRESSES,
  type FirstPasswords,
} from "../src/jobs/first-accounts-policy";
import {
  announceTarget,
  PIPED_NOTICE,
  promptNewPassword,
  readPipedStdin,
  runOperatorScript,
  withDatabase,
} from "./operator-terminal";

const SCRIPT = "first-accounts";

const HELP = `first-accounts — the first two accounts of a new deployment, and the workspace

  --owner      <address>   required: your own account, for daily work (owner of the workspace)
  --operator   <address>   required: the account that opens the console (/ops), and nothing else
  --name       "<name>"    required: your name, on both
  --workspace  "<name>"    required: the agency's name
  --dry-run                say what would be made, and whether it can be; make nothing
  --help

Make two passwords in your password manager first and save them there. You are
asked for each of them twice, hidden.

The two addresses must differ, and can never be changed later.
${TWO_ADDRESSES}. Send a mail to that one first, to see that it arrives.

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window, after the database's tables and its list of permissions are made
(RUNBOOK §11). It refuses a database that is already in use.
`;

/** Both passwords, or null when they were not given (it has said why). */
async function readBothPasswords(): Promise<FirstPasswords | null> {
  if (process.stdin.isTTY) {
    const owner = await promptNewPassword(SCRIPT, "Password for your daily account");
    if (owner === null) return null;
    const operator = await promptNewPassword(SCRIPT, "Password for the console account");
    return operator === null ? null : { owner, operator };
  }
  process.stderr.write(PIPED_NOTICE);
  const both = passwordsFromPipedStdin(await readPipedStdin());
  if (both === null) console.error(`${SCRIPT}: a pipe must bring exactly two lines: the owner's, then the console's.`);
  return both;
}

async function main(): Promise<number> {
  const parsed = parseFirstAccountsArgs(process.argv.slice(2));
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

  const { makeFirstAccounts } = await import("../src/jobs/first-accounts");
  return withDatabase(async () => {
    // Looked at first, so that nobody types four passwords into a "no".
    const looked = await makeFirstAccounts(parsed.input, null);
    if (!looked.ok) {
      console.error(`${SCRIPT}: refused: ${looked.refusal}`);
      return 1;
    }
    console.log(parsed.dryRun ? "DRY RUN — nothing was made. This would make:" : "This will make:");
    for (const line of describeFirstAccounts(parsed.input)) console.log(line);
    if (parsed.dryRun) return 0;

    const both = await readBothPasswords();
    if (both === null) {
      console.error(`${SCRIPT}: stopped — nothing was made.`);
      return 1;
    }
    const outcome = await makeFirstAccounts(parsed.input, both);
    if (!outcome.ok) {
      console.error(`${SCRIPT}: refused, and nothing was made: ${outcome.refusal}`);
      return 1;
    }
    for (const line of afterFirstAccounts(parsed.input)) console.log(line);
    return 0;
  });
}

runOperatorScript(SCRIPT, main);

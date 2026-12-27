// set-role-passwords — NEW PASSWORDS FOR THE TWO ROLES FORTLEVA SIGNS IN TO ITS
// DATABASE WITH (RUNBOOK §11 step 9, and §4 for a database that was brought back).
//
//   pnpm exec tsx scripts/set-role-passwords.ts --dry-run
//   pnpm exec tsx scripts/set-role-passwords.ts
//   pnpm exec tsx scripts/set-role-passwords.ts --help
//
// ON A DATABASE IN USE THE OLD ADDRESSES ARE DEAD AT ONCE, and Fortleva stands
// still until the new ones are in its settings: it says so and asks for a "yes".
// The two new addresses are shown once and stand in no file.
//
// The database is the one DIRECT_URL names in this window, its owner's address;
// no settings file is read. What it does is in `src/jobs/role-passwords.ts`.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/role-passwords.dbtest.ts`.
import { ownerTarget } from "../src/jobs/operator-cli";
import { afterNewPasswords, beforeNewPasswords, parseRolePasswordsArgs, refuseRoles, SHOWN_ONCE } from "../src/jobs/role-passwords-policy";
import { announceTarget, goAhead, runOperatorScript } from "./operator-terminal";

const SCRIPT = "set-role-passwords";

const HELP = `set-role-passwords — new passwords for the two roles Fortleva signs in to its database with

  --dry-run             say which database it is and whether it is in use, and change nothing
  --yes                 do not ask before going on
  --help

Set DIRECT_URL in this window, the address of the database's owner. It shows the
two new addresses once, DATABASE_URL and PLATFORM_DATABASE_URL: save them at once.
`;

async function main(): Promise<number> {
  const parsed = parseRolePasswordsArgs(process.argv.slice(2));
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  if (!announceTarget(SCRIPT, parsed.dryRun ? "   (dry run)" : "", ownerTarget(process.env))) return 1;
  const owner = process.env["DIRECT_URL"]!;

  const { readRoles, setRolePasswords, tryAddresses } = await import("../src/jobs/role-passwords");
  const found = await readRoles(owner);
  const refusal = refuseRoles(found);
  if (refusal !== null) {
    console.error(`${SCRIPT}: ${refusal}`);
    return 1;
  }
  for (const line of beforeNewPasswords(found)) console.log(line);
  if (parsed.dryRun) {
    console.log("DRY RUN — nothing was changed.");
    return 0;
  }
  if (!(await goAhead(SCRIPT, parsed.yes))) return 1;

  const newAddresses = await setRolePasswords(owner);
  for (const line of SHOWN_ONCE) console.log(line);
  // Shown before they are tried: whatever happens from here on, they are the ones that count.
  console.log(`\nDATABASE_URL\n${newAddresses[0]}\n\nPLATFORM_DATABASE_URL\n${newAddresses[1]}\n`);
  for (const line of afterNewPasswords(found, await tryAddresses(newAddresses))) console.log(line);
  return 0;
}

runOperatorScript(SCRIPT, main, "Both roles have new passwords or neither has. If no new address was shown above, run it again.");

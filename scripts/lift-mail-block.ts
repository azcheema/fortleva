// lift-mail-block — SUPPORT LETS FORTLEVA MAIL AN ADDRESS AGAIN
// (Phase 5 slice 103, founder decision C71 (f); RUNBOOK §8, "lift a block").
//
//   pnpm exec tsx scripts/lift-mail-block.ts --email <address> --reason "<why>" [--dry-run] [--yes]
//   pnpm exec tsx scripts/lift-mail-block.ts --help
//
// An address that bounced for good, or whose owner reported our mail as spam,
// gets no mail from any workspace — password resets included. Only support
// lifts that, and only on the person's own request. This removes the address
// from Fortleva's list in one audited transaction (`liftMailBlock`,
// src/jobs/lift-mail-block.ts: a `platform.system_job` row naming the address and
// your reason); Amazon's own account-level list is the second step, printed at
// the end.
//
// RUN IT AS THE OPERATOR, with the target database's DATABASE_URL and
// PLATFORM_DATABASE_URL set in the window. No file is read for them. It prints
// the database it is about to write to and what is on the list for the address,
// and asks for a "yes". `--dry-run` changes no row (its audit line still names the
// address and your reason).
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE.** Its behaviour is pinned by
// `src/jobs/mail-feedback.dbtest.ts`.
import { parseOperatorArgs } from "../src/jobs/operator-cli";
import { announceTarget, goAhead, runOperatorScript, withDatabase } from "./operator-terminal";

const SCRIPT = "lift-mail-block";

const HELP = `lift-mail-block — let Fortleva mail an address again

  --email   <address>   required: the blocked address
  --reason  "<why>"     required: written to the audit trail (e.g. "asked by phone 2026-10-08, mailbox fixed")
  --dry-run             say what is on the list for it; remove nothing
  --yes                 do not ask before removing it
  --help

Run it with the target database's DATABASE_URL and PLATFORM_DATABASE_URL set in
this window. Afterwards remove the address from Amazon's own list too:
  aws sesv2 delete-suppressed-destination --email-address <address> --region <AMAZON_SES_REGION>
`;

async function main(): Promise<number> {
  const parsed = parseOperatorArgs(process.argv.slice(2), { values: ["email", "reason"], switches: ["dry-run", "yes"] });
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  const { email, reason } = parsed.kind === "run" ? parsed.values : {};
  if (parsed.kind === "error" || !email || !reason?.trim()) {
    console.error(`${SCRIPT}: ${parsed.kind === "error" ? parsed.message : "--email and --reason are both required."}\n`);
    console.error(HELP);
    return 1;
  }
  const dryRun = parsed.switches.has("dry-run");
  if (!announceTarget(SCRIPT, dryRun ? "   (dry run)" : "")) return 1;

  const { liftMailBlock } = await import("../src/jobs/lift-mail-block");
  return withDatabase(async () => {
    const listed = await liftMailBlock(email, reason, true);
    if (!listed.found) {
      console.log("not on Fortleva's list — nothing to lift here (Amazon's own list may still hold it).");
      return 0;
    }
    console.log(`on the list: ${listed.reason} from ${listed.source ?? "?"} since ${listed.since.toISOString()}`);
    if (listed.reason === "COMPLAINT") console.log("note: COMPLAINT means they pressed 'spam' — be sure they asked for mail again.");
    if (dryRun) {
      console.log("DRY RUN — nothing was removed.");
      return 0;
    }
    if (!(await goAhead(SCRIPT, parsed.switches.has("yes")))) return 1;
    await liftMailBlock(email, reason, false);
    console.log("lifted. Now Amazon's own list:");
    console.log(`  aws sesv2 delete-suppressed-destination --email-address ${email.trim().toLowerCase()} --region <AMAZON_SES_REGION>`);
    return 0;
  });
}

runOperatorScript(SCRIPT, main);

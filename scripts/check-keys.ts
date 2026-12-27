// check-keys — DOES YOUR SAVED COPY OF THE TWO KEYS OPEN WHAT IS LOCKED?
// (C118; RUNBOOK §5.) FIELD_ENCRYPTION_KEY and BETTER_AUTH_SECRET can never be
// made again. Run it once the first login is in the vault and two-factor is on,
// and whenever a saved copy was touched: once for EACH copy, the one in the
// password manager by pasting it, the one on paper by typing it.
//
//   pnpm exec tsx scripts/check-keys.ts
//   pnpm exec tsx scripts/check-keys.ts --help
//
// It reads and changes nothing. GIVE IT THE SAVED COPY, not the server's
// settings: the copy is what is being tried. All three are read from the
// terminal, hidden, never from the command line, and never printed.
//
// Leaves with 0 when both are proven, 2 when something could not be tried with
// this copy, 1 for anything else.
//
// **AGENTS NEVER RUN THIS AGAINST A REAL DATABASE**: it takes production's own
// keys. Its behaviour is pinned by `src/jobs/check-keys.dbtest.ts`.
import {
  formatKeyCheck,
  savedKeysFromPipedStdin,
  verdictOf,
  type SavedKeys,
} from "../src/jobs/check-keys-policy";
import { parseOperatorArgs } from "../src/jobs/operator-cli";
import {
  announceTarget,
  PIPED_NOTICE,
  promptHidden,
  readPipedStdin,
  runOperatorScript,
  withDatabase,
} from "./operator-terminal";

const SCRIPT = "check-keys";

const HELP = `check-keys — try your saved copy of the two keys on what is locked with them

  --dry-run             the same: it never changes anything
  --help

Run it with production's DATABASE_URL and PLATFORM_DATABASE_URL set in this
window. It asks for three things from your saved copy, and shows none of them:
the encryption key (FIELD_ENCRYPTION_KEY), its name (FIELD_ENCRYPTION_KEY_ID)
and the sign-in secret (BETTER_AUTH_SECRET). Run it once for each copy you have:
paste the one from the password manager, type the one on paper.
`;

/** The saved copy, or null when it was not given. */
async function readSavedKeys(): Promise<SavedKeys | null> {
  if (!process.stdin.isTTY) {
    process.stderr.write(PIPED_NOTICE);
    return savedKeysFromPipedStdin(await readPipedStdin());
  }
  const encryptionKey = await promptHidden("Encryption key (hidden): ");
  if (encryptionKey === null) return null;
  // Hidden too: whoever is one line behind pastes the key here.
  const encryptionKeyName = await promptHidden("Its name (hidden): ");
  if (encryptionKeyName === null) return null;
  const signInSecret = await promptHidden("Sign-in secret (hidden): ");
  return signInSecret === null ? null : { encryptionKey, encryptionKeyName, signInSecret };
}

async function main(): Promise<number> {
  const parsed = parseOperatorArgs(process.argv.slice(2), { values: [], switches: ["dry-run"] });
  if (parsed.kind === "error") {
    console.error(`${SCRIPT}: ${parsed.message}\n`);
    console.error(HELP);
    return 1;
  }
  if (parsed.kind === "help") {
    console.log(HELP);
    return 0;
  }
  if (!announceTarget(SCRIPT)) return 1;

  const saved = await readSavedKeys();
  if (saved === null) {
    console.error(`${SCRIPT}: stopped — nothing was tried.`);
    return 1;
  }
  const { checkKeys } = await import("../src/jobs/check-keys");
  return withDatabase(async () => {
    const check = await checkKeys(saved);
    if ("refusal" in check) {
      console.error(`${SCRIPT}: ${check.refusal}`);
      return 1;
    }
    for (const line of formatKeyCheck(check)) console.log(line);
    return { right: 0, unproven: 2, wrong: 1 }[verdictOf(check)];
  });
}

runOperatorScript(SCRIPT, main);

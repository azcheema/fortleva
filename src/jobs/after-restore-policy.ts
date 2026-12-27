import { forTerminal, parseOperatorArgs } from "./operator-cli";

/**
 * AFTER A DATABASE WAS BROUGHT BACK, as pure rules (C118; RUNBOOK §4): what the
 * operator types and what they are told. `./after-restore` does the work.
 */
export type AfterRestoreArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "run"; readonly dryRun: boolean; readonly yes: boolean };

export function parseAfterRestoreArgs(argv: readonly string[]): AfterRestoreArgs {
  const parsed = parseOperatorArgs(argv, { values: [], switches: ["dry-run", "yes"] });
  return parsed.kind === "run" ? { kind: "run", dryRun: parsed.switches.has("dry-run"), yes: parsed.switches.has("yes") } : parsed;
}

/** What is ended here and spoken of afterwards, where there was some of it. */
export type Ended = {
  /** Invitations nobody had accepted, members' and clients'. */
  readonly invitations: number;
  /** Links to a login that nobody had opened. */
  readonly shareLinks: number;
  /** Mail that had not gone out, as this database has it. */
  readonly mails: number;
  /** Progress updates that waited for their hour. */
  readonly posts: number;
};

export type Restored = Ended & {
  /** When somebody last did something in a workspace. What was done later is not in this database. */
  readonly until: Date | null;
  /** The earlier runs on this database, the oldest first: when, the moment each has named, and what it ended. */
  readonly runs: readonly (Ended & { readonly at: Date; readonly until: Date | null })[];
  /** Everybody who was signed in then, clients' people too. */
  readonly signIns: number;
  /** Links and codes that waited to be used: a new password, a sign-in, a device that was trusted, a new reply address. */
  readonly waiting: number;
  readonly workspaces: readonly {
    readonly name: string;
    /** Clients' people who could sign in: these are paused. */
    readonly people: number;
    /** Those an earlier run has paused and nobody has let in since, by name. */
    readonly stillPaused: readonly string[];
    /** Those whose access the workspace itself had paused, by name. */
    readonly pausedBefore: readonly string[];
    /** Whether it has any client: then there is what a client was shown, whoever of theirs could see it. */
    readonly clients: boolean;
    /** Whether the Client portal was open. It stays as it was. */
    readonly portal: boolean;
    /** Whether Invoicing was, and with it Settings > Invoicing. */
    readonly invoicing: boolean;
    /** Clients' asks to open their sealed logins that wait for an answer, or for the clock. */
    readonly sealedAsks: number;
    /** Those among them that open by the clock, unless somebody denies them first. */
    readonly sealedOpening: readonly { readonly client: string; readonly at: Date }[];
    /** Sealed logins that stand open to their client by the clock: nobody can end that. */
    readonly sealedOpen: readonly { readonly client: string; readonly until: Date }[];
    /** Since when it has its connection to Fortnox, if there is one. */
    readonly fortnox: Date | null;
    /** Null while nothing has a number. */
    readonly nextInvoice: number | null;
  }[];
};

/** The changes of the tables: those this program has and the database lacks, and the other way round. */
export type ChangesCompared = { readonly missing: readonly string[]; readonly unknown: readonly string[] };

const changes = (n: number): string => (n === 1 ? "1 change of its tables" : `${n} changes of its tables`);

/** Why this program is not the one for this database, or null: it would miss what the other one of the two has. */
export function refuseOtherVersion({ missing, unknown }: ChangesCompared): string | null {
  if (unknown.length > 0) {
    return `the program in this folder is older than this database, which has ${changes(unknown.length)} it does not know. Get the newest one first (git pull, pnpm install, pnpm exec prisma generate), then run this again.`;
  }
  if (missing.length > 0) {
    return (
      `this database is older than the program: it lacks ${changes(missing.length)}. First, with $env:DIRECT_URL set to its owner's address: ` +
      "pnpm exec prisma migrate deploy, then pnpm exec prisma db seed (RUNBOOK §4). Then run this again."
    );
  }
  return null;
}

/** On the operator's own clock, whose hours they remember. */
export const momentInWords = (at: Date): string => {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
};

const HOUR_MS = 60 * 60_000;
type Workspaces = Restored["workspaces"];
const listed = (names: readonly string[]): string => names.map(forTerminal).join(", ");
const named = (which: Workspaces): string => listed(which.map((w) => w.name));
/** Where a number is begun and Fortnox let go of: a page that goes with its module. */
const invoicePage = (which: Workspaces): string =>
  `Settings > Invoicing${which.every((w) => w.invoicing) ? "" : " (there once Invoicing is on in Settings > Preferences)"}`;
const table = (rows: readonly (readonly [string, number])[]): string[] => rows.map(([what, n]) => `  ${`${what}:`.padEnd(48)}${n}`);

/** Said before the "yes": this is the one script that hurts on a database that was NOT brought back. */
export function beforeAfterRestore(found: Restored, now = new Date()): string[] {
  const onlyIf = "Go on only if it was brought back since then.";
  const last = found.runs.at(-1);
  return [
    "This is for a database that was just brought back as it was at an earlier time, and for no other.",
    found.until === null
      ? "Nobody has done anything in a workspace of it yet."
      : `The last thing somebody did in it is from ${momentInWords(found.until)}.${now.getTime() - found.until.getTime() < HOUR_MS ? ` THAT IS LESS THAN AN HOUR AGO. ${onlyIf}` : ""}`,
    ...(last === undefined ? [] : [`This was run on it before, on ${momentInWords(last.at)}. ${onlyIf} Its list alone: --dry-run.`]),
    "It will",
    ...table([
      ["sign everybody out, clients' people too", found.signIns],
      ["pause the clients' people who can sign in", found.workspaces.reduce((sum, w) => sum + w.people, 0)],
      ["end the links and codes that wait to be used", found.waiting],
      ["withdraw the invitations nobody has accepted", found.invitations],
      ["stop the links to a login nobody has opened", found.shareLinks],
      ["hold back mail that had not gone out", found.mails],
      ["take the hour off updates that wait for theirs", found.posts],
    ]),
  ];
}

/**
 * From which moment on everything is gone. A run after the first names a later one,
 * since whoever has signed in meanwhile has done something in it: so each is said
 * with its day, and which of them counts, only the operator can know.
 */
function sinceWhen({ runs, until }: Restored): string[] {
  const all = [...runs.map((run) => ({ until: run.until, on: run.at })), { until, on: null }];
  // Named twice, it is the last day that tells whether that was after the database was brought back.
  const moments = all.filter((one, i) => all.findLastIndex((other) => other.until?.getTime() === one.until?.getTime()) === i);
  const goThrough = "Go through these now, from the top:";
  if (moments.length > 1) {
    return [
      "This has been run before. The moment that counts is the first one named after you last brought the database back:",
      ...moments.map((m) => `    ${m.until === null ? "before anybody had done anything" : momentInWords(m.until)}  (named ${m.on === null ? "now" : `on ${momentInWords(m.on)}`})`),
      `WHAT WAS DONE AFTER IT IS GONE. ${goThrough}`,
    ];
  }
  return [
    until === null
      ? "Nobody had done anything in a workspace of this database."
      : `The last thing somebody did in it is from ${momentInWords(until)}. WHAT WAS DONE AFTER THAT IS GONE. ${goThrough}`,
  ];
}

/**
 * What only a person can put right, in the order it is to be done. A colleague who
 * can come in again and must not comes first; then client by client, what they
 * would see before who of them comes in, whom only a person lets in or invites;
 * and money last, when there is time to compare.
 *
 * `ended` is false for whoever has closed the window with this in it and only looks
 * once more: that ends nothing, so what was ended is what the earlier runs say, and
 * whoever can sign in has been let in since.
 */
export function afterAfterRestore(found: Restored, ended = true): string[] {
  const where = (is: (w: Workspaces[number]) => boolean): Workspaces => found.workspaces.filter(is);
  const was = (what: keyof Ended): boolean => (ended ? [...found.runs, found] : found.runs).some((run) => run[what] > 0);
  const held = (w: Workspaces[number]): number => w.stillPaused.length + (ended ? w.people : 0);
  const paused = where((w) => held(w) > 0);
  const still = paused.flatMap((w) => w.stillPaused);
  const shown = where((w) => w.clients);
  const byHand = shown.flatMap((w) => w.pausedBefore);
  const shut = shown.filter((w) => !w.portal);
  const asked = where((w) => w.sealedAsks > 0);
  const opening = found.workspaces.flatMap((w) => w.sealedOpening);
  const opened = found.workspaces.flatMap((w) => w.sealedOpen);
  const invoicing = where((w) => w.invoicing);
  const numbered = where((w) => w.nextInvoice !== null);
  const unnumbered = where((w) => w.nextInvoice === null);
  // A look finds connections that were made since the last run, too: by whoever has compared first, as this says, or has not.
  const lastRun = ended ? undefined : found.runs.at(-1)?.at;
  const madeSince = (w: Workspaces[number]): boolean => lastRun !== undefined && w.fortnox !== null && w.fortnox > lastRun;
  const fortnox = where((w) => w.fortnox !== null && !madeSince(w));
  const reconnected = where(madeSince);
  return [
    ended ? "Done. Everybody signs in again, with the password and the phone they had then." : "The list of its last run once more, as things stand now:",
    "",
    ...sinceWhen(found),
    "  (Did you go back at Neon? Then RUNBOOK §4, \"What was done since\", shows you nearly all of it in one list.)",
    "  - A colleague's password, phone or address that was changed since then: the OLD one works again. If it was changed",
    `    because somebody else had it, that is the first thing to do again.${shown.length > 0 ? " (A client's person comes with that client, below.)" : ""}`,
    "  - Members: whoever was taken out since then is back in, and whoever got fewer rights has the old ones.",
    `  - Settings are those of then. Look at the switches in Settings > Preferences and in Settings > Vault${invoicing.length > 0 ? "," : "."}`,
    ...(invoicing.length > 0 ? ["    and at the bank details in Settings > Invoicing."] : []),
    "  - The logins in the Vault have the passwords of then: type in again each one that was changed since.",
    "  - What somebody asked you to delete since then is back too: delete it again.",
    ...(asked.length > 0
      ? [
          `  - Clients have asked to open their sealed logins (${asked.map((w) => `${w.sealedAsks} in ${forTerminal(w.name)}`).join(", ")}), and their waiting goes on, also for`,
          "    one that was denied since then. Answer them again in the Vault.",
          ...opening.map((o) => `    Those of ${forTerminal(o.client)} open by themselves on ${momentInWords(o.at)}, unless you deny it before.`),
        ]
      : []),
    ...opened.flatMap((o) => [
      `  - The sealed logins of ${forTerminal(o.client)} stand open to them until ${momentInWords(o.until)}, and nobody can end that. If it was denied`,
      "    since then, leave that client's people paused until that hour, or change those logins.",
    ]),
    ...(was("shareLinks") ? ["  - Links to a login that nobody had opened are stopped: share those again that are still needed."] : []),
    ...(paused.length > 0
      ? [
          `  - Clients' people are paused, so that none of them can sign in: ${paused.map((w) => `${held(w)} in ${forTerminal(w.name)}`).join(", ")}.`,
          ...(still.length > 0 ? [`    Not let in since an earlier run, some of them perhaps on purpose: ${listed(still)}.`] : []),
        ]
      : []),
    ...(shown.length > 0
      ? [
          "  - Go client by client, before anybody of theirs is let in or invited.",
          ...(shut.length > 0 && ended
            ? [
                `    In ${named(shut)} the Client portal itself was closed at that time. Open it first, in Settings > Preferences: a project's`,
                "    Portal tab and the buttons for people's access are there only while it is open, and that alone lets nobody in.",
              ]
            : []),
          ...(shut.length > 0 && !ended
            ? [
                `    In ${named(shut)} the Client portal itself is closed, and opening it lets in whoever was let in or invited since. So do`,
                "    first, for each client, what they would see (below), as far as it needs no Portal tab. Then open it, in Settings >",
                '    Preferences, press "Pause access" for each of those people at once ("End access" for who has not come in yet), and',
                "    let them in again when that client's things are right.",
              ]
            : []),
          ...(shut.length > 0 ? ["    Is it to stay closed? Then let nobody in, and close it again at the end."] : []),
          "    First, what they would see:",
          "      * Hide again what was hidden from them since then, a whole project too (its Portal tab, whose preview stays empty as",
          "        long as nobody of that client is let in). Take out again what was taken out of a text they can read.",
          "      * Withdraw again the contract that was withdrawn, and mark the invoice that was paid.",
          "      * An invoice that was credited since then asks them for the money again. Credit it no second time, and get a",
          "        developer. Until then let in and invite nobody of that client, and change no address there either.",
          "      * A contract that was signed since then has to be signed once more.",
          "    Then, in that client's Contacts and in this order:",
          '      * "End access" for whoever was taken out since then.',
          "      * Whoever was made a Collaborator is a Primary contact again, who sees more: set that again.",
          "      * Change again an address that was changed, or whoever has the old one can come in. For somebody who is only",
          "        invited, that sends the invitation at once.",
        ]
      : []),
    ...(paused.length > 0
      ? [
          '      * For whoever changed a password because somebody else had it, "End access" and then "Invite to the portal".',
          '      * "Resume access" for each of the others, but not for whoever you had paused in the time that is gone.',
        ]
      : []),
    ...(byHand.length > 0 ? [`    You paused these yourselves, by then or since. Let in only whoever of them should be: ${listed(byHand)}.`] : []),
    ...(was("mails")
      ? ['  - Settings > Preferences lists the mail that was held back. Press "Send again" only for what never came.']
      : []),
    ...(was("invitations")
      ? ["  - Invitations that were still open are withdrawn, since one may have been taken back: send those again that are still wanted."]
      : []),
    ...(was("posts") ? ["  - Updates that waited for their hour are drafts without one: choose it again for those that should go out."] : []),
    "  - What was invoiced or booked after that moment is not known here: its hours look as if nobody had invoiced them, a renewal",
    "    is drafted again, and a new bookkeeping file can hold what is booked already. Compare before you issue or book anything,",
    "    or connect Fortnox again.",
    ...(numbered.length > 0
      ? [
          `  - Invoices go on with number ${numbered.map((w) => `${w.nextInvoice} in ${forTerminal(w.name)}`).join(", ")}. If that number or a higher one`,
          "    has already gone to a client, issue nothing until RUNBOOK §4, \"Invoice numbers\", is done.",
        ]
      : []),
    ...(unnumbered.length > 0
      ? [
          `  - No invoice had a number yet in ${named(unnumbered)}. If a client has got one since, begin with the number after it,`,
          `    in ${invoicePage(unnumbered)}.`,
        ]
      : []),
    ...(fortnox.length > 0
      ? [
          `  - Fortnox is connected in ${named(fortnox)}, and what was booked there since then would be booked a second time. BEFORE the`,
          `    cron jobs are on again, press "Disconnect" in ${invoicePage(fortnox)}.`,
          "    RUNBOOK §4, \"Fortnox\", says how to go on.",
        ]
      : []),
    ...(reconnected.length > 0
      ? [
          `  - Fortnox was connected in ${named(reconnected)} since. Did you compare first, as RUNBOOK §4, "Fortnox", says? If not,`,
          `    press "Disconnect" in ${invoicePage(reconnected)} before the cron jobs are on again.`,
        ]
      : []),
    "Leave this window open until you have gone through all of it. Is it closed before that, --dry-run shows this list again and",
    "changes nothing.",
  ];
}

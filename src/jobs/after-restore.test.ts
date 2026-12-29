import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AUDIT_EVENTS } from "@/audit/catalog";
import { walkSourceFiles } from "@/db/boundary-scan";
import en from "@/messages/en.json";

import {
  afterAfterRestore,
  beforeAfterRestore,
  momentInWords,
  parseAfterRestoreArgs,
  refuseOtherVersion,
  type Restored,
} from "./after-restore-policy";

/** THE HOUR AFTER A DATABASE WAS BROUGHT BACK (C118): what is said before it is put right, and what only a person can check afterwards. */
type Workspace = Restored["workspaces"][number];
const workspace = (over: Partial<Workspace> = {}): Workspace => ({
  name: "Naxdor",
  people: 0,
  stillPaused: [],
  pausedBefore: [],
  clients: true,
  portal: true,
  invoicing: true,
  sealedAsks: 0,
  sealedOpening: [],
  sealedOpen: [],
  fortnox: null,
  nextInvoice: null,
  ...over,
});
const found = (over: Partial<Restored> = {}): Restored => ({
  until: new Date(2027, 0, 31, 9, 5),
  runs: [],
  signIns: 12,
  waiting: 3,
  invitations: 2,
  shareLinks: 1,
  mails: 4,
  posts: 5,
  workspaces: [workspace()],
  ...over,
});
const connected = new Date(2026, 9, 14);
const nothing = { signIns: 0, waiting: 0, invitations: 0, shareLinks: 0, mails: 0, posts: 0 };
type Run = Restored["runs"][number];
const ran = (at: Date, over: Partial<Run> = {}): Run => ({ at, until: found().until, invitations: 0, shareLinks: 0, mails: 0, posts: 0, ...over });
const said = (over?: Partial<Restored>, ended?: boolean) => afterAfterRestore(found(over), ended).join("\n");
const asked = (over?: Partial<Restored>, now = new Date(2027, 1, 2)) => beforeAfterRestore(found(over), now).join("\n");

describe("after a backup was brought back", () => {
  it("its command line takes a dry run and a yes, and nothing else", () => {
    expect(parseAfterRestoreArgs([])).toEqual({ kind: "run", dryRun: false, yes: false });
    expect(parseAfterRestoreArgs(["--dry-run", "--yes"])).toEqual({ kind: "run", dryRun: true, yes: true });
    expect(parseAfterRestoreArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseAfterRestoreArgs(["--everybody"])).toMatchObject({ kind: "error" });
  });

  it("says first what it is for, and how much there is of each", () => {
    const lines = beforeAfterRestore(found());
    expect(lines[0]).toMatch(/just brought back .* and for no other/);
    expect(lines.map((l) => l.match(/: +(\d+)$/)?.[1]).filter(Boolean).map(Number)).toEqual([12, 0, 3, 2, 1, 4, 5]);
    // Whom an earlier run has paused cannot sign in: they are no longer among those it will pause.
    expect(asked({ workspaces: [workspace({ people: 7, stillPaused: ["Lee (Other AB)"] }), workspace({ name: "Third" }), workspace({ name: "Another", people: 2 })] })).toMatch(
      /pause the clients' people who can sign in: +9$/m,
    );
  });

  it("gives away a database that was NOT brought back before anybody says yes: it was used a moment ago, or this has been run on it", () => {
    expect(momentInWords(new Date(2027, 0, 31, 9, 5))).toBe("2027-01-31 09:05");
    expect(asked()).toMatch(/in it is from 2027-01-31 09:05\.$/m);
    expect(asked({}, new Date(2027, 0, 31, 10, 4))).toMatch(/09:05\. THAT IS LESS THAN AN HOUR AGO\. Go on only if it was brought back since/);
    expect(asked({}, new Date(2027, 0, 31, 10, 6))).not.toMatch(/HOUR AGO/);
    expect(asked({ until: null })).toMatch(/Nobody has done anything/);
    expect(asked({ runs: [ran(new Date(2026, 5, 1)), ran(new Date(2027, 1, 1, 12, 0))] })).toMatch(
      /run on it before, on 2027-02-01 12:00\. Go on only if it was brought back since then\. Its list alone: --dry-run\.$/m,
    );
  });

  it("then says from when it is, on the operator's own clock, and what to look through", () => {
    const text = said();
    expect(text).toContain("from 2027-01-31 09:05. WHAT WAS DONE AFTER THAT IS GONE");
    expect(text).toMatch(/A colleague's password, phone or address that was changed since then: the OLD one works again\..* first thing to do again\. \(A client's person comes with that client, below\.\)$/ms);
    expect(text).toMatch(/Members: whoever was taken out .* fewer rights/);
    expect(text).toMatch(/switches in Settings > Workspace and in Settings > Logins,\s+and at the bank details in Settings > Invoicing\./);
    expect(text).toMatch(/saved logins have the passwords of then/);
    expect(text).toMatch(/share those again/);
    expect(text).toMatch(/Send again/);
    expect(text).toMatch(/Invitations that were still open are withdrawn/);
    expect(text).toMatch(/drafts without one/);
    expect(said({ until: null })).toMatch(/Nobody had done anything/);
    // The runbook's step says to close the window when it is done, and not before.
    expect(text).toMatch(/Leave this window open until .* --dry-run shows this list again and\s+changes nothing\.$/);
  });

  it("goes by the moment the first run has named: a sign-in after it is something somebody did, too", () => {
    const signedIn = new Date(2027, 1, 1, 12, 20);
    const again = said({ until: signedIn, runs: [ran(new Date(2027, 1, 1, 12, 0))] });
    expect(again).toMatch(
      /first one named after you last brought the database back:\n +2027-01-31 09:05  \(named on 2027-02-01 12:00\)\n +2027-02-01 12:20  \(named now\)\nWHAT WAS DONE AFTER IT IS GONE\./,
    );
    expect(again).not.toMatch(/The last thing somebody did/);
    // The same moment is one, however often it was run. Of its days the last one tells whether the database was brought back in between.
    const twice = [ran(new Date(2027, 1, 1, 12, 0)), ran(new Date(2027, 1, 1, 15, 0))];
    expect(said({ runs: twice })).toContain("from 2027-01-31 09:05. WHAT WAS DONE AFTER THAT IS GONE");
    expect(said({ until: signedIn, runs: twice }).match(/named (?:on .*|now)(?=\))/g)).toEqual(["named on 2027-02-01 15:00", "named now"]);
    expect(said({ until: signedIn, runs: [ran(new Date(2027, 1, 1), { until: null })] })).toMatch(/ {4}before anybody had done anything  \(named on 2027-02-01 00:00\)/);
  });

  it("shows its list once more to whoever only looks, with what the earlier run has ended and nobody as paused who was let in since", () => {
    const earlier = [ran(new Date(2027, 1, 1, 12, 0), { invitations: 1, posts: 2 })];
    const workspaces = [workspace({ people: 5, stillPaused: ["Lee (Other AB)"] }), workspace({ name: "Another", people: 2 })];
    const look = said({ ...nothing, mails: 3, runs: earlier, workspaces }, false);
    expect(look).toMatch(/^The list of its last run once more, as things stand now:\n/);
    expect(look).not.toMatch(/^Done\./);
    expect(look).toMatch(/people are paused, .*: 1 in Naxdor\.$/m);
    for (const ended of [/Invitations that were still open are withdrawn/, /drafts without one/]) expect(look).toMatch(ended);
    // What waits now has not been ended by looking.
    expect(look).not.toMatch(/Send again/);
    // A real one names what both have ended.
    const both = said({ ...nothing, mails: 3, runs: earlier, workspaces });
    for (const ended of [/are withdrawn/, /drafts without one/, /Send again/, /: 6 in Naxdor, 2 in Another\.$/m]) expect(both).toMatch(ended);
  });

  it("speaks of what it has ended only where there was something", () => {
    const quiet = said({ ...nothing, workspaces: [workspace({ clients: false })] });
    for (const word of [/Send again/, /[Ii]nvitation/, /Updates/, /Links to a login/, /Clients' people/, /Client portal/, /client by client/, /sealed/, /Fortnox (?:is|was)/]) {
      expect(quiet).not.toMatch(word);
    }
  });

  it("tells who is paused, what to put right before they are let in, and who was paused already", () => {
    const text = said({
      workspaces: [
        workspace({ people: 7, pausedBefore: ["Kim Berg (Kund AB)"] }),
        workspace({ name: "Another\u001b[2J one", people: 2, portal: false }),
        workspace({ name: "Third", pausedBefore: ["Lee (Other AB)"] }),
      ],
    });
    expect(text).toMatch(/people are paused, .*: 7 in Naxdor, 2 in Another\?\[2J one\.$/m);
    expect(text).toMatch(/You paused these yourselves, by then or since\. Let in only whoever of them should be: Kim Berg \(Kund AB\), Lee \(Other AB\)\./);
    // A project's Client portal tab and the two buttons are the closed portal's own (gate 3), and with everybody paused it is safe to open.
    expect(text).toMatch(/In Another\?\[2J one the Client portal itself was closed .* Open it first, in Settings > Workspace: .* That alone lets nobody in\./s);
    const order = [
      "Go client by client",
      "itself was closed",
      "Hide again",
      "Take out again",
      "Withdraw again",
      "credited",
      "in that client's Contacts",
      '"End access" for whoever was taken out',
      "Collaborator",
      "Change again an address",
      "changed a password",
      '"Resume access"',
    ];
    const places = order.map((what) => text.indexOf(what));
    expect(places.every((at) => at > 0), order.filter((_, i) => places[i]! < 0).join()).toBe(true);
    expect(places).toEqual([...places].sort((x, y) => x - y));
    expect(said({ workspaces: [workspace({ people: 7 })] })).not.toMatch(/Client portal itself|paused these/);
  });

  it("names those an earlier run has paused as this one's own: left out, they would stay locked out", () => {
    const again = said({
      runs: [ran(new Date(2027, 1, 1))],
      workspaces: [workspace({ people: 1, stillPaused: ["Kim (Kund AB)", "Lee\u0007 (Other AB)"] }), workspace({ name: "Another", stillPaused: ["Ola (Tredje AB)"] })],
    });
    expect(again).toMatch(/people are paused, .*: 3 in Naxdor, 1 in Another\.$/m);
    // By name, or nobody could tell who was left out on purpose.
    expect(again).toMatch(/Not let in since an earlier run, .* on purpose: Kim \(Kund AB\), Lee\? \(Other AB\), Ola \(Tredje AB\)\./);
    expect(again).toContain('"Resume access"');
    expect(said({ workspaces: [workspace({ people: 1 })] })).not.toMatch(/earlier run/);
  });

  it("says what a client would see, and who would come in as whom, also where nobody of theirs could sign in yet", () => {
    // The very first client: something was hidden from them since, and the person to be invited got another address, or sees less.
    const text = said({ workspaces: [workspace({ portal: false })] });
    expect(text).toMatch(/Go client by client, before anybody of theirs is let in or invited\./);
    expect(text).toMatch(/In Naxdor the Client portal itself was closed .* Is it to stay closed\? Then let nobody in, and close it again at the end\./s);
    // A changed address is an invitation to whoever is only invited, so everything that must not be seen comes before it.
    const order = ["Hide again", "let in and invite nobody of that client, and change no address there", '"End access" for whoever was taken out', "Collaborator", "Change again an address", "sends the invitation at once", "those again that are still wanted"];
    const places = order.map((what) => text.indexOf(what));
    expect(places.every((at) => at > 0), order.filter((_, i) => places[i]! < 0).join()).toBe(true);
    expect(places).toEqual([...places].sort((x, y) => x - y));
    expect(text).not.toMatch(/are paused|"Resume access"|changed a password/);
    // Without a client there is nothing to see, and nobody to see it.
    expect(said({ workspaces: [workspace({ portal: false, clients: false })] })).not.toMatch(/client by client|Hide again/);
  });

  it("says what is so now to whoever only looks: a portal closed since, and a Fortnox connection made since", () => {
    const runs = [ran(new Date(2027, 1, 1, 12, 0))];
    const look = (over: Partial<Workspace>) => said({ runs, workspaces: [workspace(over)] }, false);
    // Perhaps closed as the quickest way to hide something from somebody who was let in: opened again, it shows it to them again.
    const closed = look({ portal: false, people: 1 });
    expect(closed).toMatch(/In Naxdor the Client portal itself is closed, and opening it lets in whoever was let in or invited since\. So do\s+first, for each client, what they would see \(below\), as far as it needs no Client portal tab\. Then open it, .* let them in again when that client's things are right\./s);
    // Whom the owner pauses by hand as this says is no longer among those the run had paused, and named all the same once nobody else waits.
    expect(look({ pausedBefore: ["Kim (Kund AB)"] })).toMatch(/You paused these yourselves, by then or since\. .*: Kim \(Kund AB\)\./);
    expect(closed).not.toMatch(/lets nobody in/);
    for (const button of [en.clients.contacts.pauseAccess, en.clients.contacts.revokeAccess]) expect(closed).toContain(`"${button}"`);
    expect(look({})).not.toMatch(/itself is closed|stay closed/);
    // Disconnected, compared and connected again, as the list has said; or connected again without that.
    expect(look({ fortnox: connected })).toMatch(/Fortnox is connected in Naxdor/);
    const since = new Date(2027, 1, 1, 13, 0);
    expect(look({ fortnox: since })).toMatch(/Fortnox was connected in Naxdor since\. Did you compare first, .* If not,\s+press "Disconnect" in Settings > Invoicing before the cron jobs/);
    expect(look({ fortnox: since })).not.toMatch(/Fortnox is connected/);
    // A run is another matter: the database was brought back once more, and that connection with it.
    expect(said({ runs, workspaces: [workspace({ fortnox: since })] })).toMatch(/Fortnox is connected in Naxdor/);
  });

  it("and before that, which sealed logins go on by the clock: those an answer still stops, and those nothing stops", () => {
    const text = said({
      workspaces: [
        workspace({
          people: 1,
          sealedAsks: 1,
          sealedOpening: [{ client: "Third\u0007 AB", at: new Date(2027, 1, 2, 8, 30) }],
          sealedOpen: [{ client: "Kund\u0007 AB", until: new Date(2027, 1, 3, 10, 0) }],
        }),
        workspace({ name: "Another", sealedAsks: 2 }),
      ],
    });
    expect(text).toContain("(1 in Naxdor, 2 in Another)");
    expect(text).toMatch(/Those of Third\? AB open by themselves on 2027-02-02 08:30, unless you deny it before/);
    expect(text).toMatch(/sealed logins of Kund\? AB stand open to them until 2027-02-03 10:00, and nobody can end that/);
    for (const first of ["sealed logins (", "stand open"]) expect(text.indexOf(first)).toBeLessThan(text.indexOf('"Resume access"'));
    expect(said({ workspaces: [workspace({ sealedAsks: 1 })] })).not.toMatch(/stand open|open by themselves/);
  });

  it("calls the app's pages and buttons, and the runbook's paragraphs, by their names", () => {
    const text = said({
      workspaces: [workspace({ people: 1, portal: false, sealedAsks: 1, fortnox: connected, nextInvoice: 1042 }), workspace({ name: "Another" })],
    });
    const paragraphs = [...readFileSync("docs/RUNBOOK.md", "utf8").matchAll(/^\*\*([^*]+?)[.,]?\*\*/gm)].map((m) => m[1]!);
    const { contacts } = en.clients;
    const [runbook, app] = [
      paragraphs,
      [contacts.resumeAccess, contacts.revokeAccess, contacts.invite, en.settings.preferences.unsent.again, en.settings.invoicing.fortnox.disconnect.submit],
    ];
    const quoted = [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    expect(quoted.filter((name) => !app.includes(name)).sort()).toEqual(["Fortnox", "Invoice numbers", "What was done since"]);
    for (const name of app) expect(quoted).toContain(name);
    for (const name of quoted.filter((q) => !app.includes(q))) expect(runbook, name).toContain(name);

    const pages = [en.nav.preferences, en.nav.vaultSettings, en.nav.invoiceSettings].map((page) => `${en.nav.settings} > ${page}`);
    expect(new Set(text.match(/Settings > [A-Z][a-z]+/g))).toEqual(new Set(pages));
    const { portal, invoicing } = en.settings.preferences.modules;
    const { CONTACT_PRIMARY, CONTACT_COLLABORATOR } = contacts.profiles;
    for (const name of [en.nav.members, en.clients.tabs.contacts, en.nav.vault, en.projects.tabs.updates, en.projects.tabs.portal, CONTACT_PRIMARY, CONTACT_COLLABORATOR]) {
      expect(text).toContain(name);
    }
    const off = said({ workspaces: [workspace({ people: 1, portal: false, invoicing: false })] });
    for (const sentence of [`the ${portal} itself was closed`, `once ${invoicing} is on`]) expect(off).toContain(sentence);
  });

  it("never keeps quiet about money: what this database does not know is not there to be counted", () => {
    const text = said({ ...nothing, workspaces: [workspace({ nextInvoice: 1042 }), workspace({ name: "Third" })] });
    expect(text).toMatch(/invoiced or booked after that moment is not known here.* before you issue or book anything,\s+or connect Fortnox again\./s);
    expect(text).toMatch(/go on with number 1042 in Naxdor\. If that number or a higher one/);
    expect(text).toMatch(/No invoice had a number yet in Third\. If a client has got one since, begin with the number after it,\s+in Settings > Invoicing\./);
    expect(said(nothing)).not.toMatch(/go on with number/);
    // Invoicing was off at that time and may have been switched on since: the numbers still count, and that page is not there yet.
    const off = said({ workspaces: [workspace({ invoicing: false, fortnox: connected })] });
    expect(off).toMatch(/begin with the number after it,\s+in Settings > Invoicing \(there once Invoicing is on in Settings > Workspace\)\./);
    expect(off).toMatch(/press "Disconnect" in Settings > Invoicing \(there once Invoicing is on in Settings > Workspace\)\./);
    expect(off).not.toMatch(/bank details/);
    expect(off).toMatch(/in Settings > Logins\.$/m);
  });

  it("and names the workspaces that would book in Fortnox a second time", () => {
    expect(said({ workspaces: [workspace({ fortnox: connected }), workspace({ name: "Another", fortnox: connected }), workspace({ name: "Third" })] })).toMatch(
      /Fortnox is connected in Naxdor, Another, .* booked a second time\. BEFORE the\s+cron jobs are on again, press "Disconnect" in Settings > Invoicing\.$/m,
    );
  });
});

/** The names an event's metadata is written with, wherever a file writes one. */
function metadataNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const { index } of text.matchAll(/\bmetadata: \{/g)) {
    let end = text.indexOf("{", index);
    for (let depth = 0; end < text.length; end += 1) {
      depth += text[end] === "{" ? 1 : text[end] === "}" ? -1 : 0;
      if (depth === 0) break;
    }
    for (const [, name] of text.slice(index, end + 1).matchAll(/(\w+)(?=\s*[:,}])/g)) names.add(name!);
  }
  return names;
}

describe("what the runbook says to look for in the log", () => {
  it("is what the program writes there, and what the runbook's own statement lists", () => {
    const runbook = readFileSync("docs/RUNBOOK.md", "utf8");
    const chapter = runbook.slice(runbook.indexOf("**What was done since.**"), runbook.indexOf("**Invoice numbers.**"));
    const leftOut = new RegExp(chapter.match(/e\.action !~ '([^']+)'/)![1]!);
    const src = join(process.cwd(), "src");
    const files = walkSourceFiles(src)
      .filter((file) => !/\.(?:test|dbtest)\.tsx?$/.test(file) && file !== "audit/catalog.ts")
      .map((file) => readFileSync(join(src, file), "utf8"));
    const code = files.join("\n");
    const listed = Object.keys(AUDIT_EVENTS).filter((action) => code.includes(`"${action}"`) && !leftOut.test(action));

    const steps = chapter.split(/^(?=\d\. )/m).slice(1);
    expect(steps).toHaveLength(6);
    // What lets a client's person in stands in the last one, after everything that person would see.
    for (const step of steps.slice(0, 5)) expect(step).not.toMatch(/`contact\.|Invite to the portal|sends the invitation/);
    const people = ["contact.access_revoked", "contact.suspended", '"portalProfile"', '"email"', "password_changed"].map((act) => steps[5]!.indexOf(`\`${act}\``));
    expect(people[0]).toBeGreaterThan(0);
    expect(people).toEqual([...people].sort((x, y) => x - y));
    const words = steps.flatMap((step) => [...step.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
    const actions = words.filter((word) => !word.includes('"'));
    expect(actions.length).toBeGreaterThan(25);
    for (const word of actions) expect(listed.filter((action) => action.includes(word)), word).not.toEqual([]);
    // The words at a line's end are the log's own: a name something is written with, and the value it can have.
    const written = metadataNames(code);
    expect(written.has("secretChanged") && !written.has("portalProfiles")).toBe(true);
    for (const word of words.filter((w) => w.includes('":'))) {
      const [, name, value] = word.match(/^"(\w+)": (.+)$/)!;
      expect(written.has(name!), word).toBe(true);
      if (value!.startsWith('"')) expect(code, word).toContain(value);
    }
    // One alone is a field that was changed, as the act it stands with lists them.
    const alone = [...chapter.matchAll(/`([\w.]+)` with `("\w+")` at the end/g)];
    expect(alone.map((m) => m[2])).toEqual(words.filter((w) => /^"\w+"$/.test(w)));
    for (const [, action, field] of alone) {
      expect(files.some((file) => file.includes(`"${action}"`) && file.includes(`.push(${field})`)), field).toBe(true);
    }
  });
});

describe("the program and the database are of one version", () => {
  it("or it says which is the older one, and what to do first", () => {
    expect(refuseOtherVersion({ missing: [], unknown: [] })).toBeNull();
    expect(refuseOtherVersion({ missing: ["20270101_a"], unknown: [] })).toMatch(/lacks 1 change of its tables.*migrate deploy, then .*db seed/);
    expect(refuseOtherVersion({ missing: ["a", "b"], unknown: [] })).toMatch(/lacks 2 changes of its tables/);
    expect(refuseOtherVersion({ missing: ["a"], unknown: ["b"] })).toMatch(/program in this folder is older .*git pull, pnpm install, pnpm exec prisma generate/);
  });
});

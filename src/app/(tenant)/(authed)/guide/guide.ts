/**
 * THE GUIDE (slice 157; founder decision C120 (d)): one page that says how
 * Fortleva hangs together and how the usual things are done, for somebody who
 * has never been shown it. The texts are the messages under `guide`; this file
 * says what is there, and for whom.
 *
 * IT QUOTES THE SCREEN, AND NEVER FROM MEMORY. A button or a page that an answer
 * names stands in the text as `<b>{newInvoice}</b>`, and `says` tells which
 * message draws it on the screen. Rename the button and the guide says the new
 * name the same day; take it away and `guide.test.ts` is red.
 *
 * WHAT A READER CANNOT DO IS LEFT OUT, as in the menu and by the same codes: a
 * way to do something that ends at a page they may not open is worse than none.
 */

import type { Says } from "@/lib/guide-words";

export const GUIDE_GROUPS = ["clients", "work", "time", "money", "logins", "you"] as const;
export type GuideGroup = (typeof GUIDE_GROUPS)[number];

/**
 * The cards of a page in two columns, cut where the two come out most even. In rows, as
 * a grid lays them, a short card leaves a hole beside a long one. They are read down the
 * first column and then down the second, which on a phone is one column in the same order.
 */
export function inTwoColumns<T>(cards: readonly T[], height: (card: T) => number): T[][] {
  const total = cards.reduce((sum, card) => sum + height(card), 0);
  let cut = cards.length;
  let uneven = total;
  let above = 0;
  cards.forEach((card, i) => {
    above += height(card);
    const now = Math.abs(total - 2 * above);
    if (now < uneven) [cut, uneven] = [i + 1, now];
  });
  return [cards.slice(0, cut), cards.slice(cut)].filter((column) => column.length > 0);
}

/** Where a line leads: a page of the menu by its id (`../nav.ts`, which has its name and address), and a place on it. */
export type Way = { readonly page: string; readonly at?: string };

/** The things in the picture, by where they stand in it; each under the name the menu or a tab gives it. */
export type PictureThing = {
  readonly id: string;
  readonly box: "project" | "money" | "kept";
  /** The message that names it on the screen. */
  readonly name: string;
  /** The code that shows it in the menu or on a tab. */
  readonly needs: string;
};

export const PICTURE: readonly PictureThing[] = [
  { id: "milestones", box: "project", name: "projects.tabs.timeline", needs: "project:view" },
  { id: "tasks", box: "project", name: "nav.tasks", needs: "work_item:view" },
  { id: "time", box: "project", name: "nav.time", needs: "time:track" },
  { id: "updates", box: "project", name: "projects.tabs.updates", needs: "project_update:view" },
  { id: "files", box: "project", name: "nav.files", needs: "document:view" },
  { id: "contracts", box: "money", name: "nav.contracts", needs: "contract:view" },
  { id: "agreements", box: "money", name: "clients.tabs.agreements", needs: "service:view" },
  { id: "invoices", box: "money", name: "nav.invoices", needs: "invoice:view" },
  { id: "contacts", box: "kept", name: "clients.tabs.contacts", needs: "client:view" },
  { id: "logins", box: "kept", name: "nav.vault", needs: "credential:view" },
  { id: "assets", box: "kept", name: "clients.tabs.assets", needs: "asset:view" },
];

/** A job from its first day to its last: a line each, leading to where it is done. */
export type JobStep = { readonly id: string; readonly needs: string; readonly portal?: true; readonly go: Way };

export const JOB: readonly JobStep[] = [
  { id: "client", needs: "client:create", go: { page: "clients", at: "new-client" } },
  { id: "people", needs: "client:manage_contacts", go: { page: "clients" } },
  { id: "project", needs: "project:create", go: { page: "projects", at: "new-project" } },
  { id: "tasks", needs: "work_item:create", go: { page: "projects" } },
  { id: "hours", needs: "time:track", go: { page: "time" } },
  { id: "tell", needs: "project_update:publish", portal: true, go: { page: "projects" } },
  { id: "invoice", needs: "invoice:issue", go: { page: "invoices", at: "new-invoice" } },
];

export type GuideQuestion = {
  readonly id: string;
  readonly group: GuideGroup;
  /** Every one of these codes, on all four gates; none = everybody. Never a ✦ code (`accessibleCodes`). */
  readonly needs: readonly string[];
  /** It is about the client portal: nobody asks it, or could do what it says, while the workspace has that closed. */
  readonly portal?: true;
  /** How many steps the answer has: `guide.answers.<id>.s1`, `s2`, … */
  readonly steps: number;
  /** The steps are facts and not things to do one after another: no numbers before them. */
  readonly facts?: true;
  readonly says: Says;
  /** Where it begins: the button under the answer. */
  readonly go?: Way;
};

/** Whether a line is for this reader: every code it asks about, and the client portal where it speaks of it. */
export const isFor = (
  line: { readonly needs: string | readonly string[]; readonly portal?: true },
  held: ReadonlySet<string>,
  portal: boolean,
): boolean => (portal || !line.portal) && [line.needs].flat().every((code) => held.has(code));

const CLIENTS: Way = { page: "clients" };
const PROJECTS: Way = { page: "projects" };

/** Said in more than one answer. */
const SHARED = { private: "visibility.internal", shared: "visibility.clientVisible" } as const;
const SETTINGS = { settings: "nav.settings" } as const;
const MAIN_CONTACT = { main: "clients.contacts.profiles.CONTACT_PRIMARY" } as const;

export const QUESTIONS: readonly GuideQuestion[] = [
  // ── Clients and their portal ──────────────────────────────────────
  {
    id: "addClient",
    group: "clients",
    needs: ["client:create"],
    steps: 2,
    says: {
      clients: "nav.clients",
      add: "clients.create.submit",
      overview: "clients.tabs.overview",
      details: "common.addDetails",
    },
    go: { page: "clients", at: "new-client" },
  },
  {
    id: "letIn",
    group: "clients",
    needs: ["client:manage_contacts", "project:manage_portal"],
    steps: 3,
    says: {
      contacts: "clients.tabs.contacts",
      invite: "clients.contacts.inviteOnAdd",
      add: "clients.contacts.add",
      portal: "projects.tabs.portal",
      open: "projects.portal.enabled",
      ...SHARED,
    },
    go: CLIENTS,
  },
  {
    id: "sees",
    group: "clients",
    needs: ["work_item:view"],
    portal: true,
    steps: 4,
    facts: true,
    says: { ...SHARED, ...MAIN_CONTACT },
  },
  {
    id: "seeAsClient",
    group: "clients",
    needs: ["project:manage_portal"],
    steps: 1,
    says: { portal: "projects.tabs.portal", preview: "projects.portal.preview.title" },
    go: PROJECTS,
  },
  {
    id: "approval",
    group: "clients",
    needs: ["document:upload", "document:edit", "document:change_visibility", "project:manage_versions"],
    portal: true,
    steps: 4,
    facts: true,
    says: {
      ...MAIN_CONTACT,
      files: "projects.tabs.files",
      deliverable: "files.upload.deliverable",
      shared: SHARED.shared,
      ask: "files.requestSignoff",
      milestones: "projects.tabs.timeline",
      askVersion: "projects.timeline.requestSignoff",
    },
    go: PROJECTS,
  },
  {
    id: "requests",
    group: "clients",
    needs: ["work_item:triage"],
    portal: true,
    steps: 2,
    facts: true,
    says: {
      tasks: "projects.tabs.tasks",
      requests: "projects.tabs.triage",
      accept: "projects.triage.verbs.ACCEPT",
      decline: "projects.triage.verbs.DECLINE",
      snooze: "projects.triage.verbs.SNOOZE",
    },
    go: PROJECTS,
  },
  {
    id: "clientEmails",
    group: "clients",
    needs: ["client:manage_contacts", "settings:view"],
    steps: 3,
    facts: true,
    says: { ...SETTINGS, workspace: "nav.preferences" },
    go: { page: "preferences" },
  },
  {
    id: "endAccess",
    group: "clients",
    needs: ["client:manage_contacts"],
    steps: 2,
    says: { contacts: "clients.tabs.contacts", pause: "clients.contacts.pauseAccess", end: "clients.contacts.revokeAccess" },
    go: CLIENTS,
  },

  // ── Projects and tasks ────────────────────────────────────────────
  {
    id: "today",
    group: "work",
    needs: ["work_item:view"],
    steps: 2,
    facts: true,
    says: { home: "nav.home", tasks: "nav.tasks", calendar: "nav.calendar" },
    go: { page: "home" },
  },
  {
    id: "newProject",
    group: "work",
    needs: ["project:create"],
    steps: 2,
    says: { projects: "nav.projects", form: "projects.create.title", create: "projects.create.submit" },
    go: { page: "projects", at: "new-project" },
  },
  {
    id: "newTask",
    group: "work",
    needs: ["work_item:create", "work_item:edit"],
    steps: 2,
    says: { newTask: "projects.newTask", person: "projects.item.properties.assignee", due: "projects.item.properties.dueDate" },
    go: PROJECTS,
  },
  {
    id: "views",
    group: "work",
    needs: ["work_item:view"],
    steps: 3,
    facts: true,
    says: { board: "projects.tabs.board", list: "projects.tabs.backlog", requests: "projects.tabs.triage" },
    go: PROJECTS,
  },
  {
    id: "milestone",
    group: "work",
    // The second starts one and completes it.
    needs: ["project:view", "project:manage_versions"],
    steps: 2,
    facts: true,
    says: {
      milestones: "projects.tabs.timeline",
      start: "projects.timeline.start",
      complete: "projects.timeline.complete",
    },
    go: PROJECTS,
  },
  {
    id: "update",
    group: "work",
    needs: ["project_update:create", "project_update:publish"],
    portal: true,
    steps: 3,
    says: {
      updates: "projects.tabs.updates",
      newUpdate: "projects.updates.new",
      publish: "projects.updates.composer.publish",
      private: SHARED.private,
    },
    go: PROJECTS,
  },
  {
    id: "repeat",
    group: "work",
    needs: ["work_item:edit", "work_item:create"],
    steps: 2,
    says: {
      more: "projects.item.more",
      repeat: "projects.item.properties.repeat",
      monthly: "projects.item.repeat.rhythm.MONTHLY",
    },
    go: { page: "tasks" },
  },
  {
    id: "template",
    group: "work",
    needs: ["project_template:manage", "project:create"],
    steps: 2,
    says: {
      settings: "projects.settingsPage.link",
      save: "projects.template.open",
      template: "projects.create.template",
      form: "projects.create.title",
    },
    go: PROJECTS,
  },
  {
    id: "importTasks",
    group: "work",
    needs: ["work_item:create", "work_item:edit"],
    steps: 2,
    says: { tasks: "projects.tabs.tasks", list: "projects.tabs.backlog", importTasks: "projects.backlog.importLink" },
    go: PROJECTS,
  },
  {
    id: "mistake",
    group: "work",
    needs: ["work_item:delete", "client:view", "project:view"],
    steps: 2,
    facts: true,
    says: {
      tasks: "projects.tabs.tasks",
      list: "projects.tabs.backlog",
      deleted: "projects.backlog.binLink",
      archived: "clients.showArchived",
      settings: "projects.settingsPage.link",
    },
    go: PROJECTS,
  },

  // ── Time ──────────────────────────────────────────────────────────
  {
    id: "hours",
    group: "time",
    needs: ["time:track"],
    steps: 2,
    facts: true,
    says: {
      start: "projects.item.timer.start",
      stop: "projects.item.timer.stop",
      time: "nav.time",
      entry: "time.newEntry.title",
    },
    go: { page: "time" },
  },
  {
    id: "forgotTimer",
    group: "time",
    needs: ["time:track"],
    steps: 2,
    facts: true,
    says: { time: "nav.time", check: "time.week.badges.review" },
    go: { page: "time" },
  },
  {
    id: "price",
    group: "time",
    // The second opens the page.
    needs: ["rate:manage_bill", "rate:view_bill"],
    steps: 2,
    facts: true,
    says: { ...SETTINGS, rates: "nav.rates", add: "settings.rates.form.title" },
    go: { page: "rates", at: "new-rate" },
  },
  {
    id: "clientHours",
    group: "time",
    needs: ["project:manage_portal", "time:view_team"],
    steps: 2,
    facts: true,
    says: { portal: "projects.tabs.portal", sharing: "projects.portal.hoursSharing" },
    go: PROJECTS,
  },

  // ── Invoices and contracts ────────────────────────────────────────
  {
    id: "invoice",
    group: "money",
    needs: ["invoice:create", "invoice:issue", "invoice:send"],
    steps: 4,
    says: {
      invoices: "nav.invoices",
      begin: "invoices.list.newTitle",
      create: "invoices.new.create",
      hours: "invoices.draft.addHours",
      line: "invoices.lines.add",
      issue: "invoices.issue.button",
      send: "invoices.send.button",
      ...SETTINGS,
      invoicing: "nav.invoiceSettings",
    },
    go: { page: "invoices", at: "new-invoice" },
  },
  {
    id: "paid",
    group: "money",
    needs: ["invoice:record_payment"],
    steps: 2,
    facts: true,
    says: {
      paid: "invoices.payment.button",
      waiting: "invoices.list.tabs.waiting",
      overdue: "invoices.list.tabs.overdue",
    },
    go: { page: "invoices" },
  },
  {
    id: "wrongInvoice",
    group: "money",
    needs: ["invoice:credit"],
    steps: 2,
    says: { credit: "invoices.credit.button", copy: "invoices.credit.copy" },
    go: { page: "invoices" },
  },
  {
    id: "recurring",
    group: "money",
    needs: ["service:create", "service:edit", "invoice:view"],
    steps: 2,
    says: { agreements: "clients.tabs.agreements", each: "clients.services.invoicing.label" },
    go: CLIENTS,
  },
  {
    id: "contract",
    group: "money",
    needs: ["contract:create", "contract:send"],
    portal: true,
    steps: 4,
    says: {
      ...MAIN_CONTACT,
      contracts: "nav.contracts",
      form: "contracts.list.newTitle",
      start: "contracts.new.create",
      send: "contracts.send.button",
      upload: "contracts.upload.button",
    },
    go: { page: "contracts", at: "new-contract" },
  },
  {
    id: "contractOrAgreement",
    group: "money",
    needs: ["contract:view", "service:view"],
    steps: 2,
    facts: true,
    says: { contracts: "nav.contracts", agreements: "clients.tabs.agreements" },
  },
  {
    id: "monthlyReport",
    group: "money",
    needs: ["report:view", "report:upload", "document:upload", "document:change_visibility"],
    portal: true,
    steps: 2,
    says: { reports: "clients.tabs.reports", make: "clients.reports.make.submit", publish: "clients.reports.menu.publish" },
    go: CLIENTS,
  },

  // ── Logins ────────────────────────────────────────────────────────
  {
    id: "keepLogin",
    group: "logins",
    needs: ["credential:view", "credential:create"],
    steps: 2,
    facts: true,
    says: { logins: "nav.vault", ...SETTINGS, account: "nav.account" },
    go: { page: "vault" },
  },
  {
    id: "shareLogin",
    group: "logins",
    // Sharing itself is a ✦ code, which this page does not ask about: the one that changes a login, in the same hands.
    needs: ["credential:edit"],
    steps: 2,
    says: { share: "vault.share.menu" },
    go: { page: "vault" },
  },
  {
    id: "getLogin",
    group: "logins",
    needs: ["credential:view", "credential:create"],
    portal: true,
    steps: 2,
    facts: true,
    says: { send: "portal.sendLogin.cta", logins: "nav.vault", askFor: "vault.asks.dialog.open" },
    go: CLIENTS,
  },

  // ── You and your team ─────────────────────────────────────────────
  {
    id: "colleague",
    group: "you",
    needs: ["member:view", "member:invite", "role:view"],
    steps: 2,
    says: { ...SETTINGS, members: "nav.members", send: "members.invite.submit", roles: "nav.roles" },
    go: { page: "members", at: "new-member" },
  },
  {
    id: "inbox",
    group: "you",
    needs: [],
    steps: 2,
    facts: true,
    says: { archive: "inbox.row.archive" },
    go: { page: "inbox" },
  },
  {
    id: "find",
    group: "you",
    needs: [],
    steps: 2,
    facts: true,
    says: { projects: "nav.projects" },
    go: { page: "search" },
  },
  {
    id: "fewerEmails",
    group: "you",
    needs: [],
    steps: 1,
    facts: true,
    says: { ...SETTINGS, notifications: "nav.notifications" },
    go: { page: "notifications" },
  },
  {
    id: "phone",
    group: "you",
    needs: [],
    steps: 2,
    says: { ...SETTINGS, notifications: "nav.notifications", turnOn: "settings.notifications.push.turnOn" },
  },
  {
    id: "language",
    group: "you",
    needs: [],
    steps: 1,
    facts: true,
    says: { ...SETTINGS, account: "nav.account", language: "account.language.title" },
    go: { page: "account", at: "locale" },
  },
];

/** Every code the texts ask about; the page asks them together with the menu's own (`RAIL_CODES`), in one call. */
export const GUIDE_CODES: readonly string[] = [
  ...new Set([...PICTURE.map((p) => p.needs), ...JOB.map((j) => j.needs), ...QUESTIONS.flatMap((q) => q.needs)]),
];

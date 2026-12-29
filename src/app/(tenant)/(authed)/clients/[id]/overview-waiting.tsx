import {
  FileClockIcon,
  FolderKanbanIcon,
  KeyRoundIcon,
  LockKeyholeOpenIcon,
  MailIcon,
  MailWarningIcon,
  MailXIcon,
  PencilLineIcon,
  ReceiptTextIcon,
  ScrollTextIcon,
  SendIcon,
} from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";

import type { ClientGlance } from "@/clients/glance";
import type { ClientDetail } from "@/clients/service";
import type { SignInState } from "@/clients/sign-in-window";
import { WaitingList, type WaitingRow } from "@/components/semantic";
import { activityHref } from "@/lib/activity-plan";
import { localDateString } from "@/lib/duration";
import { formatShortDay } from "@/lib/format";
import { linesOf, namedUpTo } from "@/lib/named-or-counted";

/**
 * WHAT IS WAITING FOR THE TEAM AND WHAT FOR THE CLIENT (slice 158), over everything the
 * two have together: one line for each project, which leads to the project's own card of
 * this name, and then what belongs to no project — files, contracts, logins, invoices, and
 * the people who have been asked in and have not come.
 *
 * What the reader may not know is not here, by the permission of its own source
 * (`readClientGlance`; for an invitation that has run out, `readContactSignIns`), and
 * with something left out the card never says that nothing waits.
 */
export async function ClientWaiting({
  client,
  glance,
  signIns,
  blocked,
  today,
  timeZone,
}: {
  client: ClientDetail;
  glance: ClientGlance;
  /** Null for a reader who may not see them, and while nobody has been asked in. */
  signIns: ReadonlyMap<string, SignInState> | null;
  /** Of the invited, the addresses that mail does not reach (`undeliverableAmong`). */
  blocked: ReadonlySet<string>;
  /** The reader's day. */
  today: string;
  timeZone: string;
}) {
  const [t, tProject, locale] = await Promise.all([
    getTranslations("clients.overview.waiting"),
    // The project's own card says the same things in the same words.
    getTranslations("projects.overview.waiting"),
    getLocale(),
  ]);
  const base = `/clients/${client.id}`;
  const invoices = (show: "unsent" | "waiting" | "overdue") => `/invoices?client=${client.id}&show=${show}`;
  const since = (iso: string) => tProject("since", { date: formatShortDay(locale, iso, today) });
  const sinceMoment = (at: Date | null) => (at === null ? {} : { since: since(localDateString(at, timeZone)) });
  /** "2 tasks are past their day · 1 file they want changes to": of each kind, unless there is none. */
  const counted = (kinds: readonly (readonly [number | boolean, string])[]) =>
    kinds.flatMap(([any, words]) => (any ? [words] : [])).join(" · ");
  const updateLine = (update: ClientGlance["projects"][number]["team"]["update"]) =>
    update?.toClient
      ? tProject(update.late ? "updateLate" : "updateDue")
      : tProject(update?.late ? "teamUpdateLate" : "teamUpdateDue");

  const team: WaitingRow[] = [];
  const theirs: WaitingRow[] = [];

  for (const project of glance.projects) {
    const row = {
      key: `project-${project.key}`,
      icon: FolderKanbanIcon,
      text: project.name,
      // One that is put away has only requests to answer, and no card that lists them.
      href: project.archived ? `/projects/${project.key}/triage` : `/projects/${project.key}`,
    };
    const ours = project.team;
    // In the order of the project's own card.
    const forTeam = counted([
      [ours.late, tProject("late", { count: ours.late })],
      [ours.launch, tProject("launch")],
      [ours.milestones, tProject("milestones", { count: ours.milestones })],
      [ours.requests, tProject("requests", { count: ours.requests })],
      [ours.handedBack, tProject("handedBackCount", { count: ours.handedBack })],
      [ours.files, tProject("sentBackFiles", { count: ours.files })],
      [ours.versions, tProject("sentBackVersions", { count: ours.versions })],
      [ours.update !== null, updateLine(ours.update)],
      [ours.lead, t("noLead")],
    ]);
    if (forTeam) {
      team.push({ ...row, detail: forTeam, late: ours.late > 0 || ours.launch || ours.milestones > 0 || ours.update?.late === true });
    }
    const asked = project.client;
    const forClient = counted([
      [asked.tasks, tProject("withClient", { count: asked.tasks })],
      [asked.files, tProject("askedFiles", { count: asked.files })],
      [asked.versions, tProject("askedVersions", { count: asked.versions })],
    ]);
    if (forClient) theirs.push({ ...row, detail: forClient });
  }

  if (glance.files) {
    const href = `${base}/files`;
    team.push(
      ...linesOf<(typeof glance.files.sentBack.named)[number], WaitingRow>(
        glance.files.sentBack,
        (file) => ({
          key: `file-${file.id}`,
          icon: PencilLineIcon,
          text: tProject("sentBackFile", { name: file.name }),
          href,
          ...sinceMoment(file.at),
        }),
        (count) => ({ key: "files-back", icon: PencilLineIcon, text: tProject("sentBackFiles", { count }), href }),
      ),
    );
    theirs.push(
      ...linesOf<(typeof glance.files.asked.named)[number], WaitingRow>(
        glance.files.asked,
        (file) => ({
          key: `file-${file.id}`,
          icon: FileClockIcon,
          text: tProject("askedFile", { name: file.name }),
          href,
          ...sinceMoment(file.at),
        }),
        (count) => ({ key: "files-asked", icon: FileClockIcon, text: tProject("askedFiles", { count }), href }),
      ),
    );
  }

  if (glance.contracts) {
    const { toSign, toSendAgain, shutOut } = glance.contracts;
    const icon = ScrollTextIcon;
    team.push(
      ...linesOf<(typeof toSendAgain.named)[number], WaitingRow>(
        toSendAgain,
        (contract) => ({
          key: `contract-${contract.id}`,
          icon,
          text: t("contractAgain", { title: contract.title }),
          href: `/contracts/${contract.id}`,
        }),
        (count) => ({ key: "contracts-again", icon, text: t("contractsAgain", { count }), href: `${base}/contracts` }),
      ),
      ...linesOf<(typeof shutOut.named)[number], WaitingRow>(
        shutOut,
        (contract) => ({
          key: `contract-${contract.id}`,
          icon,
          text: t("contractShutOut", { title: contract.title }),
          href: `/contracts/${contract.id}`,
        }),
        (count) => ({ key: "contracts-shut-out", icon, text: t("contractsShutOut", { count }), href: `${base}/contracts` }),
      ),
    );
    theirs.push(
      ...linesOf<(typeof toSign.named)[number], WaitingRow>(
        toSign,
        (contract) => ({
          key: `contract-${contract.id}`,
          icon,
          text: t("contract", { title: contract.title }),
          href: `/contracts/${contract.id}`,
          ...sinceMoment(contract.sentAt),
        }),
        (count) => ({ key: "contracts", icon, text: t("contracts", { count }), href: `${base}/contracts` }),
      ),
    );
  }

  // The client's and its projects' together: the Logins tab lists them all.
  if (glance.logins) {
    const { waiting, stuck } = glance.logins;
    const row = { icon: KeyRoundIcon, href: `${base}/vault` };
    if (stuck > 0) team.push({ ...row, key: "logins-stuck", text: tProject("loginsStuck", { count: stuck }) });
    if (waiting > 0) theirs.push({ ...row, key: "logins", text: tProject("logins", { count: waiting }) });
  }
  for (const ask of glance.sealedAsks ?? []) {
    team.push({
      key: `sealed-${ask.id}`,
      icon: LockKeyholeOpenIcon,
      text: t("sealedAsk"),
      href: `/vault/requests/${ask.id}`,
      ...sinceMoment(ask.askedAt),
    });
  }

  if (glance.portalOpen) {
    const invited = client.contacts.filter((c) => c.portalStatus === "INVITED");
    // An invitation that never came is the team's to put right, whether it still works or not.
    const unreached = invited.filter((c) => blocked.has(c.email.trim().toLowerCase()));
    const over = invited.filter((c) => !unreached.includes(c) && signIns?.get(c.id)?.kind === "inviteOver");
    const href = `${base}/contacts`;
    team.push(
      ...linesOf<(typeof unreached)[number], WaitingRow>(
        namedUpTo(unreached),
        (person) => ({ key: `unreached-${person.id}`, icon: MailXIcon, text: t("unreached", { name: person.name }), href }),
        (count) => ({ key: "unreached", icon: MailXIcon, text: t("unreachedCount", { count }), href }),
      ),
      ...linesOf<(typeof over)[number], WaitingRow>(
        namedUpTo(over),
        (person) => ({ key: `invite-over-${person.id}`, icon: MailWarningIcon, text: t("inviteOver", { name: person.name }), href }),
        (count) => ({ key: "invites-over", icon: MailWarningIcon, text: t("invitesOver", { count }), href }),
      ),
    );
    theirs.push(
      ...linesOf<(typeof invited)[number], WaitingRow>(
        namedUpTo(invited.filter((c) => !over.includes(c) && !unreached.includes(c))),
        (person) => ({ key: `invited-${person.id}`, icon: MailIcon, text: t("invited", { name: person.name }), href }),
        (count) => ({ key: "invited", icon: MailIcon, text: t("invitedCount", { count }), href }),
      ),
    );
  }

  if (glance.invoices) {
    const { unsent, waiting, late } = glance.invoices;
    if (unsent > 0) {
      team.push({ key: "unsent", icon: SendIcon, text: t("unsent", { count: unsent }), href: invoices("unsent") });
    }
    team.push(
      ...linesOf<(typeof late.ours.named)[number], WaitingRow>(
        late.ours,
        (invoice) => ({
          key: `invoice-${invoice.id}`,
          icon: SendIcon,
          text: t("neverSent", { number: invoice.number }),
          href: `/invoices/${invoice.id}`,
          since: since(invoice.due),
          late: true,
        }),
        (count) => ({ key: "never-sent", icon: SendIcon, text: t("neverSentCount", { count }), href: invoices("overdue"), late: true }),
      ),
    );
    theirs.push(
      ...linesOf<(typeof late.theirs.named)[number], WaitingRow>(
        late.theirs,
        (invoice) => ({
          key: `invoice-${invoice.id}`,
          icon: ReceiptTextIcon,
          text: t("overdue", { number: invoice.number }),
          href: `/invoices/${invoice.id}`,
          since: since(invoice.due),
          late: true,
        }),
        (count) => ({ key: "overdue", icon: ReceiptTextIcon, text: t("overdueCount", { count }), href: invoices("overdue"), late: true }),
      ),
    );
    if (waiting.count > 0) {
      theirs.push({
        key: "to-pay",
        icon: ReceiptTextIcon,
        text: t("toPay", { count: waiting.count }),
        href: invoices("waiting"),
      });
    }
  }

  return (
    <WaitingList
      title={tProject("title")}
      groups={[
        { key: "team", heading: tProject("team"), rows: team },
        { key: "client", heading: tProject("client", { client: client.name }), rows: theirs },
      ]}
      nothing={glance.seesAll ? tProject("nothing", { client: client.name }) : tProject("nothingSeen")}
      testId="client-waiting"
    >
      {glance.activity ? (
        <Link
          href={activityHref({ project: null, client: client.id, until: null, skip: 0 })}
          className="rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {t("activity")}
        </Link>
      ) : null}
    </WaitingList>
  );
}

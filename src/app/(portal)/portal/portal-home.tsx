import { getTimeZone, getTranslations } from "next-intl/server";
import Link from "next/link";

import { Callout, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { listPortalPendingDeliverables } from "@/documents/portal";
import { countPortalContractsToSign } from "@/modules/contracts/portal";
import { countPortalLoginAsks, portalCanSendLogins } from "@/modules/vault";
import {
  listPortalAgencyReplies,
  listPortalTasks,
  listPortalUpdates,
  type PortalProjectTasks,
  type PortalUpdate,
} from "@/modules/work";
import { portalReadOrNull, type PortalPrincipal } from "@/portal";
import type { PortalPendingApproval } from "@/portal/signoff";
import { fileAnchor, versionAnchor } from "@/portal/signoff-vocabulary";
import { listPortalPendingVersions, listPortalProjectCards, listPortalProjects } from "@/projects/portal";

import { contractsShown } from "./contracts-shown";
import { PortalFrame } from "./portal-frame";
import { AgencyReplyItem, PortalTasksEmpty, ProjectTasks, TaskToDoItem } from "./task-list";

/**
 * THE PORTAL HOME, AS A COMPONENT — everything `/portal` is, minus the
 * decision about who is asking.
 *
 * It exists because of View-as-Contact (Phase 3 slice 5) and it is the
 * mechanism behind that slice's one hard claim. SECURITY.md §5.1
 * requires the member-facing view to be "output byte-compared to a real
 * contact session in CI", and the only way a comparison like that can
 * keep passing is if there is nothing to compare: ONE component, two
 * routes, differing in how the principal was obtained and in nothing
 * else. `/portal` gets it from a contact session
 * (`requirePortalContext()`); `/view-as` synthesises it from a contact
 * row a member has been authorised to look through
 * (`synthesiseContactPrincipal()`). Both hand it here.
 *
 * WHICH IS WHY THE PRINCIPAL IS A PROP AND NOT A LOOKUP. If this file
 * called `requirePortalContext()` it would be a portal-plane component,
 * and View-as — which runs under the MEMBER'S session, by founder
 * decision — would have had to grow its own copy of this page. Two
 * copies is exactly the arrangement the pins forbid: the preview would
 * be right on the day it was written and wrong after the first
 * narrowing nobody remembered to mirror.
 *
 * NOTHING IN HERE MAY REACH FOR A REQUEST CONTEXT, for the same reason
 * `task-list.tsx` says so at the top: on the member plane there is no
 * contact session to find, and a component that looked for one would
 * throw at render. The contact's NAME comes in as a prop. Their LANGUAGE
 * and TIME ZONE do not — those are the whole request's, pinned above
 * every layout by `src/clients/view-as-context.ts`, because next-intl's server
 * hooks read the request config and cannot be handed one per subtree.
 *
 * ONE SURFACE FOR EVERY AUTHORIZATION REFUSAL, and it is the
 * load-bearing line. `portalReadOrNull` turns every `AuthzError` into
 * `null`, and `null` renders the same empty state as a client with no
 * project in the portal. A contact of a tenant whose plan lacks
 * the module, one whose agency switched the portal off and one whose
 * profile does not hold the capability all see the same page, byte for
 * byte. A denial reason is a
 * fact about the AGENCY, and the portal is the one surface where the
 * agency's facts are not the reader's to have (`src/portal/render.ts`).
 *
 * That property is inherited by View-as unchanged, which is worth
 * stating because it is the one place it could be thought a bug: a
 * member inside View-as sees the SAME undifferentiated empty page a
 * contact would. The member's explanation lives on the Portal tab,
 * where the blockers are computed member-side from rows they may read
 * anyway — never from this call's denial.
 *
 * THE REQUEST LINK IS HERE AND THE REQUEST FORM IS NOT (slice 6a), and
 * the split is View-as again. Everything in this component is rendered
 * under a MEMBER session by `/view-as` as well, so a form placed here
 * would show a member a submit button that can only be refused as
 * signed out — every portal action takes its principal from
 * `requirePortalContext()`, so a member cannot drive one, but being
 * unable to is not the same as not being invited to try. A LINK is
 * genuinely part of what the client sees, so it stays; the form lives
 * one navigation on, at `/portal/requests/new`, where only a contact
 * can be. The byte comparison is unaffected either way: both routes
 * render this file, so both render the same link or neither does.
 */

/**
 * `data-portal-surface` is the boundary the byte comparison is drawn
 * around, and it is on the frame rather than on the page so that the
 * portal's CHROME is inside it too — the bar, the agency's mark and the
 * "signed in as" line are as much "what the client sees" as the task
 * list. What is OUTSIDE it is the red View-as banner, which is the only
 * thing on that route a contact never gets. Naming the boundary in the
 * markup, rather than agreeing on a CSS selector in a spec file, is
 * what stops the test from silently comparing less than it claims.
 */
export async function PortalHome({
  principal,
  name,
}: {
  principal: PortalPrincipal;
  name: string;
}) {
  const t = await getTranslations("portal");
  // Which day is "today" for a card's next milestone, as on the project's page.
  const timeZone = await getTimeZone();
  // EVERY PROJECT OF THEIRS HAS A CARD (slice 151), with where it stands under
  // its name, whatever has been shared in it so far: a first sign-in meets the
  // project and not an empty page.
  const cards = await portalReadOrNull("listPortalProjectCards", () => listPortalProjectCards(principal, { timeZone }));
  // WHAT IS IN A CARD FOLLOWS THE PROJECT'S SECTION SWITCHES (Phase 3 slice
  // 80, founder decision C47, and its home answer of 2026-09-30): a project
  // whose Tasks are hidden lists the client's own requests alone, one
  // whose Updates are hidden has no excerpt, one whose Milestones are hidden
  // no plan. The "Waiting on you" card above them does not
  // follow them — every row on it still leads in, as decided.
  const list = await portalReadOrNull("listPortalTasks", () =>
    listPortalTasks(principal, { followSectionSwitches: true }),
  );
  // THE LINK IS SHOWN ONLY WHEN THE SUBMIT WOULD WORK. It asks the same
  // question `/portal/requests/new` asks — the portal-enabled projects
  // of this client, under `portal.request.create` — so a contact whose
  // profile does not hold the verb, or whose agency has no project
  // switched on, is not offered a door that opens onto the plane's
  // uniform empty page. One extra bounded read, and it is the read that
  // decides the chrome.
  //
  // SEQUENTIAL, NOT `Promise.all`, and a code review was right about
  // why. These are two independent TRANSACTIONS, so the parallel form
  // really would overlap — but `portalReadOrNull` swallows only
  // `AuthzError`, so if both rejected with something else (a dropped
  // connection on this page is the realistic case) `Promise.all` would
  // surface the first and leave the second an UNHANDLED rejection.
  // Trading one round trip on a low-traffic page for that is the right
  // way round.
  const requestTargets = await portalReadOrNull("listPortalProjects", () =>
    listPortalProjects(principal, "portal.request.create"),
  );
  // The newest published update per project (Phase 3), another
  // sequential read under the same rule as those above.
  const latest = await portalReadOrNull("listPortalUpdates", () =>
    listPortalUpdates(principal, { latestOnly: true, followSectionSwitches: true }),
  );
  // THE OPEN ASKS, ACROSS PROJECTS — UI.md §4's "action items first"
  // (the sign-off slice): the versions and the deliverables waiting on
  // THIS reader's decision, two more sequential reads under the same
  // rule as those above. Each answers empty, not refused, for a
  // profile that cannot sign, so a collaborator's home simply has no
  // card. The row names the thing and leads straight to where the
  // control sits beside what it is about (slice 152): a version's place on
  // its project's rail, a file's row on the files page — which has every
  // file, whatever the project's page is set to show.
  const pendingVersions = await portalReadOrNull("listPortalPendingVersions", () =>
    listPortalPendingVersions(principal),
  );
  const pendingDeliverables = await portalReadOrNull("listPortalPendingDeliverables", () =>
    listPortalPendingDeliverables(principal),
  );
  // THE TASKS THIS READER WAS ASKED TO DO and has not ticked (slice 151): the
  // ones the Monday summary counts, which used to be listed only on each
  // project's own page.
  const toDo = await portalReadOrNull("listPortalTasks", () => listPortalTasks(principal, { waitingOnYou: true }));
  // "YOUR AGENCY REPLIED" (Phase 3 slice 76, founder decision C45): the
  // shared tasks whose newest comment the client can see is the agency's,
  // from the last two weeks — UI.md §4's "questions awaiting reply".
  // Sequential, under the same rule as the reads above. A row clears when
  // somebody at the client writes back on the task.
  const replies = await portalReadOrNull("listPortalAgencyReplies", () => listPortalAgencyReplies(principal));
  const asks: readonly PortalPendingApproval[] = [...(pendingVersions ?? []), ...(pendingDeliverables ?? [])];
  const waiting = (toDo?.projects ?? []).flatMap((p) => p.tasks.map((task) => ({ task, projectName: p.projectName })));
  // One row per task, as on the project page: one they were asked to do AND
  // that was answered leads to the same page either way, and says both.
  const answeredAt = new Map((replies ?? []).map((reply) => [reply.taskId, reply.repliedAt]));
  const replied = (replies ?? []).filter((reply) => !waiting.some(({ task }) => task.id === reply.taskId));
  const updateByProject = new Map<string, PortalUpdate>((latest ?? []).map((u) => [u.projectId, u]));
  const summaryByProject = new Map((cards ?? []).map((c) => [c.id, c.summary]));
  // The projects with tasks first, in the task list's own order, then those
  // with an update, then the rest by name: the first mention of each stands.
  const projects: PortalProjectTasks[] = [
    ...(list?.projects ?? []),
    ...(latest ?? []).map((u) => ({ projectId: u.projectId, projectKey: u.projectKey, projectName: u.projectName, tasks: [] })),
    ...(cards ?? []).map((c) => ({ projectId: c.id, projectKey: c.key, projectName: c.name, tasks: [] })),
  ].filter((p, i, all) => all.findIndex((q) => q.projectId === p.projectId) === i);
  // Whose rows stand on "Waiting on you", so that their cards below do not say "nothing here".
  const waitedOn = new Set([
    ...asks.map((ask) => ask.project?.key),
    ...(toDo?.projects ?? []).map((p) => p.projectKey),
    ...(replies ?? []).map((reply) => reply.project.key),
  ]);
  const canRequest = (requestTargets?.length ?? 0) > 0;
  // "SEND US A LOGIN" (Phase 3V slice 96, C64 (a)) — drawn only when the page
  // it opens would take one: the capability, both modules, the agency's
  // switch, the contact's standing. One more sequential read, under the same
  // rule as those above; View-as asks it for the contact being looked
  // through and gets the same answer, so the byte comparison holds.
  const canSendLogins = (await portalReadOrNull("portalCanSendLogins", () => portalCanSendLogins(principal))) === true;
  // THE AGENCY'S ASKS FOR A LOGIN (Phase 3V slice 98, C66 (a)) — the open
  // asks of THIS contact, as a COUNT only, never their names (the design
  // review's medium): this component is rendered by View-as under a MEMBER
  // session, which never passed the vault's door, and what a client's
  // logins are called stays behind it. The names are on
  // `/portal/send-login`, which only a contact reaches. Sequential, under
  // the same rule as the reads above.
  // Asked only while sending is open: both answer from the same standing
  // and switch, so a closed one is 0 without two more transactions.
  const loginAsks = canSendLogins
    ? ((await portalReadOrNull("countPortalLoginAsks", () => countPortalLoginAsks(principal))) ?? 0)
    : 0;
  // CONTRACTS WAITING FOR THIS PERSON'S SIGNATURE (Phase 4 slice 112b2, C85
  // (d)) — a COUNT and a link, never a title, for the login asks' reason:
  // View-as renders this card under a member session that may hold no
  // `contract:view`. Asked only when the nav's own answer says there is a
  // contract to see (`./contracts-shown`, once per request — the frame reuses
  // it), so a client with none pays no transaction. Sequential, as above.
  const contractsToSign = (await contractsShown(principal))
    ? ((await portalReadOrNull("countPortalContractsToSign", () => countPortalContractsToSign(principal))) ?? 0)
    : 0;

  return (
    <PortalFrame name={name} principal={principal} nav="home">
      <Page>
        <div className="flex flex-col gap-6">
          <PageHeader
            title={t("title")}
            description={t("description")}
            actions={
              canRequest || canSendLogins ? (
                <div className="flex flex-wrap items-center gap-2">
                  {canSendLogins ? (
                    <Button asChild variant="outline" size="sm">
                      {/* No prefetch: rendered on the member plane too (View-as). */}
                      <Link href="/portal/send-login" prefetch={false}>
                        {t("sendLogin.cta")}
                      </Link>
                    </Button>
                  ) : null}
                  {canRequest ? (
                    <Button asChild size="sm">
                      {/* No prefetch: on `/view-as` a prefetch of a portal-gated
                          route carries a member cookie and is refused, on every
                          render. */}
                      <Link href="/portal/requests/new" prefetch={false}>
                        {t("requests.cta")}
                      </Link>
                    </Button>
                  ) : null}
                </div>
              ) : null
            }
          />
          {asks.length > 0 || waiting.length > 0 || replied.length > 0 || loginAsks > 0 || contractsToSign > 0 ? (
            <SectionCard
              title={t("actionItems.title")}
              description={t("actionItems.description")}
              contentClassName="p-4"
            >
              <ul data-slot="portal-action-items" className="flex flex-col gap-2">
                {contractsToSign > 0 ? (
                  <li
                    data-slot="portal-action-item"
                    data-kind="contract"
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                  >
                    <span className="text-sm text-foreground">
                      {t("actionItems.contracts", { count: contractsToSign })}
                    </span>
                    <Button asChild variant="outline" size="sm">
                      {/* No prefetch: rendered on the member plane too (View-as). */}
                      <Link href="/portal/contracts" prefetch={false}>
                        {t("actionItems.contractsOpen")}
                      </Link>
                    </Button>
                  </li>
                ) : null}
                {loginAsks > 0 ? (
                  <li
                    data-slot="portal-action-item"
                    data-kind="login-ask"
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                  >
                    <span className="text-sm text-foreground">{t("actionItems.loginAsks", { count: loginAsks })}</span>
                    <Button asChild variant="outline" size="sm">
                      {/* No prefetch: rendered on the member plane too (View-as). */}
                      <Link href="/portal/send-login" prefetch={false}>
                        {t("actionItems.loginAsksOpen")}
                      </Link>
                    </Button>
                  </li>
                ) : null}
                {asks.map((ask) => {
                  const href =
                    ask.kind === "version"
                      ? `/portal/projects/${ask.project.key}#${versionAnchor(ask.id)}`
                      : `/portal/files#${fileAnchor(ask.id)}`;
                  return (
                    <li
                      key={`${ask.kind}-${ask.id}`}
                      data-slot="portal-action-item"
                      data-kind={ask.kind}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                    >
                      <span className="flex min-w-0 flex-col gap-0.5">
                        {/* ONE text node, not two: adjacent text children
                            render with a `<!-- -->` marker on a document
                            load and without one on a client navigation,
                            which is exactly the byte the View-as
                            comparison then sees (measured on this card). */}
                        <span className="text-sm text-foreground">
                          {ask.kind === "version"
                            ? `${t("actionItems.signoffVersion", { version: ask.version })}${ask.title ? ` · ${ask.title}` : ""}`
                            : t("actionItems.signoffDeliverable", { name: ask.name, number: ask.versionNumber })}
                        </span>
                        {ask.project ? (
                          <span className="text-xs text-muted-foreground">{ask.project.name}</span>
                        ) : null}
                      </span>
                      <Button asChild variant="outline" size="sm">
                        {/* No prefetch: rendered on the member plane too (View-as). */}
                        <Link href={href} prefetch={false}>
                          {t("actionItems.review")}
                        </Link>
                      </Button>
                    </li>
                  );
                })}
                {waiting.map(({ task, projectName }) => (
                  <TaskToDoItem key={`task-${task.id}`} task={task} projectName={projectName} repliedAt={answeredAt.get(task.id)} />
                ))}
                {replied.map((reply) => (
                  <AgencyReplyItem key={`reply-${reply.taskId}`} reply={reply} showProject />
                ))}
              </ul>
            </SectionCard>
          ) : null}
          {projects.length === 0 &&
          asks.length === 0 &&
          waiting.length === 0 &&
          replied.length === 0 &&
          loginAsks === 0 &&
          contractsToSign === 0 ? (
            // Shared with the member app's Portal tab since 2026-09-21,
            // so the preview there and this page cannot drift apart —
            // see `task-list.tsx` for why the variant and the glyph are
            // what they are.
            <PortalTasksEmpty />
          ) : (
            <>
              {list?.truncated ? (
                <Callout tone="info">{t("tasks.truncated", { count: list.shown })}</Callout>
              ) : null}
              {projects.map((project) => (
                <ProjectTasks
                  key={project.projectId}
                  project={project}
                  update={updateByProject.get(project.projectId) ?? null}
                  summary={summaryByProject.get(project.projectId) ?? null}
                  more={list?.truncated === true || waitedOn.has(project.projectKey)}
                />
              ))}
            </>
          )}
        </div>
      </Page>
    </PortalFrame>
  );
}

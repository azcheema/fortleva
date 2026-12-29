import type { Metadata } from "next";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChartNoAxesGanttIcon,
  FolderKanbanIcon,
  GlobeIcon,
  ListIcon,
  PlusIcon,
} from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { isAuthorized } from "@/authz/authorize";
import { JumpLink } from "@/components/jump-link";
import {
  DataTable,
  EmptyState,
  EntityChip,
  MemberAvatar,
  Page,
  PageHeader,
  ProgressMeter,
  SectionCard,
  StatusBadge,
} from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { withTenant } from "@/db";
import { parseProjectsParams, projectsHref } from "@/lib/lineup-plan";
import { requireTenantContext } from "@/members/tenant-context";
// Off the barrel on purpose: the templates are one feature's service.
import { listTemplateChoices } from "@/modules/work/templates/service";
import { listProjectClients, listProjects } from "@/projects/service";

import { NeedsClient } from "../clients/needs-client";
import { CreateProjectForm } from "./create-project-form";
import { createProjectAction } from "./actions";
import { ProjectsTimeline } from "./projects-timeline";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("projects");
  return { title: t("shortTitle") };
}

/**
 * /projects (UI.md §3.1): one table per client, grouped under that
 * client's own EntityChip, so the identity colour is the thing the eye
 * lands on before it reads a word.
 *
 * The key column is fixed at 10ch of the mono face, so keys of unequal
 * length still form a straight left edge. Milestone progress is a
 * meter whose accessible value is the count beside it, never the bar.
 * Portal state is a BRAND badge with a globe — never the warm fill,
 * which product-wide means "Client can see" and nothing else.
 *
 * `?view=timeline` (slice 130, C107) draws the same projects on one
 * timeline instead (`ProjectsTimeline`); the header's List · Timeline
 * switch moves between the two.
 */
export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { membership, actor } = await requireTenantContext();
  // Slice 130 (C107 (a)): `?view=timeline` is the same projects on one
  // timeline; the list stays the default. Read strictly (`parseProjectsParams`).
  const params = parseProjectsParams(await searchParams);
  const includeArchived = params.view === "list" && params.archived;
  const t = await getTranslations("projects");
  const tCommon = await getTranslations("common");
  const ctx = { tenantId: membership.tenantId, actor };

  const [groups, canCreate] = await Promise.all([
    // The timeline makes its own read (`ProjectsTimeline`); the list's is not wasted on it.
    params.view === "list" ? listProjects(ctx, { includeArchived }) : Promise.resolve([]),
    withTenant(membership.tenantId, { type: "member", id: membership.memberId }, (tx) =>
      isAuthorized(tx, actor, "project:create"),
    ),
  ]);
  const clients = canCreate ? await listProjectClients(ctx) : [];
  // Slice 124: the templates the form offers, and today in the workspace's zone.
  const templates = canCreate ? await listTemplateChoices(ctx) : { choices: [], today: "" };
  const canCreateHere = canCreate && clients.length > 0;
  // Nobody to make one for (slice 150): said where the form would stand, but for an empty list, whose own box says it.
  const needsClient = canCreate && clients.length === 0 && (params.view === "timeline" || groups.length > 0);

  return (
    <Page width="wide">
      <PageHeader
        title={t("title")}
        actions={
          <>
            {/* First, because the other view has none: what stands after it keeps its place. */}
            {params.view === "list" ? (
              <Button asChild variant="outline" size="sm">
                <Link href={projectsHref({ ...params, archived: !includeArchived })}>
                  {includeArchived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                  {includeArchived ? t("hideArchived") : t("showArchived")}
                </Link>
              </Button>
            ) : null}
            {/* List · Timeline (C107 (a)): two links, the one shown marked current. */}
            <nav aria-label={t("lineup.viewSwitch")} className="flex items-center gap-1" data-testid="projects-view-switch">
              <Button asChild variant={params.view === "list" ? "secondary" : "ghost"} size="sm">
                <Link href={projectsHref({ ...params, view: "list" })} aria-current={params.view === "list" ? "page" : undefined} data-testid="projects-view-list">
                  <ListIcon />
                  {t("lineup.viewList")}
                </Link>
              </Button>
              <Button asChild variant={params.view === "timeline" ? "secondary" : "ghost"} size="sm">
                <Link
                  href={projectsHref({ ...params, view: "timeline" })}
                  aria-current={params.view === "timeline" ? "page" : undefined}
                  data-testid="projects-view-timeline"
                >
                  <ChartNoAxesGanttIcon />
                  {t("lineup.viewTimeline")}
                </Link>
              </Button>
            </nav>
            {canCreateHere ? (
              <Button asChild size="sm">
                <JumpLink to="new-project">
                  <PlusIcon />
                  {t("create.title")}
                </JumpLink>
              </Button>
            ) : null}
          </>
        }
      />

      {params.view === "timeline" ? (
        <ProjectsTimeline ctx={ctx} from={params.from} />
      ) : (
      <section className="mt-6 flex flex-col gap-8">
        {groups.length === 0 ? (
          <SectionCard>
            {canCreate ? (
              clients.length === 0 ? (
                <NeedsClient ctx={ctx} why="project" />
              ) : (
                <EmptyState
                  variant="empty"
                  icon={FolderKanbanIcon}
                  title={t("empty.title")}
                  body={t("empty.description")}
                  action={
                    <Button asChild size="sm">
                      <JumpLink to="new-project">
                        <PlusIcon />
                        {t("create.title")}
                      </JumpLink>
                    </Button>
                  }
                />
              )
            ) : (
              <EmptyState
                variant="forbidden"
                title={t("empty.scoped")}
                body={t("empty.scopedDescription")}
              />
            )}
          </SectionCard>
        ) : (
          groups.map((g) => (
            <div key={g.clientId} className="flex flex-col gap-2">
              {/* The count belongs to the group heading, beside the name it
                  counts — not stranded at the far right of the row. */}
              <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                <EntityChip
                  id={g.clientId}
                  name={g.clientName}
                  kind="client"
                  size="md"
                  href={`/clients/${g.clientId}`}
                  className="font-medium"
                />
                <span className="num shrink-0 text-xs text-muted-foreground">
                  {tCommon("projects", { count: g.projects.length })}
                </span>
              </h2>
              {/* One table per client, stacked — so the columns are pinned
                  rather than measured. With auto layout each group sized
                  its own columns from its own rows and the six headings
                  landed at six different x positions down the page.
                  `table-fixed` alone does that: every column but the name
                  carries its own width, so the name takes the same
                  remainder in every group. It does NOT need a floor —
                  `min-w-3xl` was one (48rem), and since a fixed table
                  cannot be widened by content it was a CONSTANT 768 − box
                  of sideways scroll at every width under 768: 412px over a
                  phone's 356px box (`KNOWN_OVERFLOW`, slice-17 owed (f)).
                  Removing it costs nothing — the name cell's chip is
                  `max-w-full` and truncates — and `max-w-[420px]` went
                  with it: measured, a fixed table ignores it at every
                  width (the cap and no cap size identically). */}
              <DataTable scrollLabel={g.clientName}>
                <Table className="table-fixed">
                  <TableHeader>
                    <TableRow>
                      {/* As wide as its heading, which a fixed column does not
                          widen for ("Short name" ran into "Project" beside it,
                          slice 155). It waits for `medium`: on a phone its 96px
                          are the project's name's. */}
                      <TableHead priority="medium" className="w-24">
                        {t("columns.key")}
                      </TableHead>
                      <TableHead>{t("columns.name")}</TableHead>
                      <TableHead className="w-36">{t("columns.status")}</TableHead>
                      <TableHead priority="low" className="w-28">
                        {t("columns.portal")}
                      </TableHead>
                      {/* `lower` (984px box), not `low` (736): the widths
                          are pinned, so the name column is what is left
                          over, and at a 736px box six columns left it 67px
                          — three characters of a project name. Lead is the
                          widest and the least identifying of the five, so
                          it waits for the 1280px-with-rail box that can
                          afford it; there the name keeps 315px, and at 736
                          it keeps 291. */}
                      <TableHead priority="lower" className="w-56">
                        {t("columns.lead")}
                      </TableHead>
                      <TableHead priority="medium" className="w-32 text-right">
                        {t("columns.milestones")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {g.projects.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell priority="medium" className="num-id font-mono text-xs text-muted-foreground">
                          {p.key}
                        </TableCell>
                        <TableCell>
                          <EntityChip
                            id={p.id}
                            name={p.name}
                            kind="project"
                            href={`/projects/${p.key}`}
                            className="font-medium"
                          />
                        </TableCell>
                        <TableCell>
                          <StatusBadge domain="projectStatus" value={p.status} />
                        </TableCell>
                        {/* Presence, not absence: "Off" and "No lead" on every
                            row is body-weight text that reads as data. A muted
                            dash says the same thing and stops competing with
                            the project name for the eye. */}
                        <TableCell priority="low">
                          {p.portalEnabled ? (
                            <Badge variant="brand">
                              <GlobeIcon aria-hidden="true" />
                              {t("portalState.on")}
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground" title={t("portalState.off")}>
                              {"—"}
                              <span className="sr-only">{t("portalState.off")}</span>
                            </span>
                          )}
                        </TableCell>
                        <TableCell priority="lower">
                          {p.leadName ? (
                            <span className="flex min-w-0 items-center gap-2">
                              <MemberAvatar id={p.leadMemberId} name={p.leadName} size="sm" />
                              <span className="truncate">{p.leadName}</span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground" title={t("overview.leadNone")}>
                              {"—"}
                              <span className="sr-only">{t("overview.leadNone")}</span>
                            </span>
                          )}
                        </TableCell>
                        {/* One shape per column: a project with no milestones
                            gets the same meter at zero, not an em-dash. */}
                        <TableCell priority="medium" className="text-right">
                          <ProgressMeter
                            value={p.milestoneDone}
                            total={p.milestoneTotal}
                            label={t("milestonesProgress", {
                              done: p.milestoneDone,
                              total: p.milestoneTotal,
                            })}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </DataTable>
            </div>
          ))
        )}
      </section>
      )}

      {canCreateHere ? (
        <div className="mt-8">
          <SectionCard
            id="new-project"
            title={t("create.title")}
            description={t("create.description")}
          >
            <CreateProjectForm
              action={createProjectAction}
              clients={clients}
              templates={templates.choices}
              today={templates.today}
              // Only the LIST's empty state hands focus to the form: on the
              // timeline `groups` is never read, so it is always empty, and
              // a fresh load would scroll the chart away into the Name field
              // (the slice-130 review's MEDIUM).
              autoFocus={params.view === "list" && groups.length === 0}
            />
          </SectionCard>
        </div>
      ) : needsClient ? (
        <div className="mt-8">
          <SectionCard id="new-project" title={t("create.title")}>
            <NeedsClient ctx={ctx} why="project" />
          </SectionCard>
        </div>
      ) : null}
    </Page>
  );
}

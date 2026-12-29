import type { Metadata } from "next";
import { ExternalLinkIcon, GlobeIcon, SettingsIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { isAuthorized } from "@/authz/authorize";
import { Callout, EntityTile, HealthChip, Page, PageHeader, StatusBadge } from "@/components/semantic";
import { withTenant } from "@/db";
import { hasAccess } from "@/entitlements/resolver";
import { requireTenantContext } from "@/members/tenant-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TabNav } from "@/components/tab-nav";

import { loadProject } from "./data";
import { NewTaskButton } from "./new-task-button";
import { hasProjectSettings } from "./project-settings";
import { projectTabs } from "./project-tabs";
import { TasksSwitch } from "./tasks-switch";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ key: string }>;
}): Promise<Metadata> {
  const { key } = await params;
  const project = await loadProject(key);
  return { title: `${project.key} · ${project.name}` };
}

/**
 * /projects/[key] shell (UI.md §3.1): the eight tabs of `projectTabs`, and on
 * the three pages that show the project's tasks the switch between them
 * (`TasksSwitch`; slice 156, C120 (b)). Overview is the landing tab: it says
 * how the project is going, and there is no board to land on for one with no
 * work yet.
 *
 * Four tabs are conditional, and each is HIDDEN rather than disabled when its
 * permission is missing (§3.1): Files on `document:view`, Logins on
 * `credential:view`, Time on `time:view_team`, Client portal on
 * `project:manage_portal`; the switch's Requests on `work_item:triage`. A
 * hidden tab is not a gate — every one of those pages carries its own.
 *
 * What the project is set up with is behind the gear in the header, for whoever
 * may change some of it.
 *
 * The header is the project's identity in one line: the key in the
 * mono face (it is a code, and it is typed), the name, then the two
 * facts that change how the project behaves — its status and whether a
 * client can reach it at all. The client sits above as an EntityChip,
 * so the workspace colour is present on every tab.
 */
export default async function ProjectLayout({
  params,
  children,
}: {
  params: Promise<{ key: string }>;
  children: React.ReactNode;
}) {
  const { key } = await params;
  const project = await loadProject(key);
  const t = await getTranslations("projects");
  const base = `/projects/${project.key}`;
  // 2T: the Time tab (rollups, budget, reports) is a team surface. The
  // finance-gated Money page is a sub-view of it (UI.md §3.1) at its
  // pinned route /projects/[key]/money, so the tab stays lit there.
  const { membership, actor } = await requireTenantContext();
  // TWO CHECKS, TWO HELPERS, and the difference is the whole reason
  // `hasAccess` exists. `isAuthorized` runs gate 4 only; `hasAccess`
  // runs all four. The Portal tab needs all four because §3.1 says a
  // module-gated item is HIDDEN when the entitlement or the tenant
  // preference is off — and the page behind this tab starts with
  // `requireAccess`, so a tab lit on the permission alone would have led
  // a tenant with the portal switched off straight into an error
  // boundary (measured, 2026-09-21). Time's check is left as it was:
  // changing it is a behaviour change for the `time` module and belongs
  // in a slice that can test it.
  const [canViewTime, canManagePortal, canCreateTask] = await withTenant(
    membership.tenantId,
    { type: "member", id: membership.memberId },
    // SEQUENTIAL, NOT `Promise.all`, and the first cut of this got it
    // wrong in a way only the browser could show. A Prisma interactive
    // transaction is ONE connection: two multi-query operations started
    // concurrently on the same `tx` interleave their statements on it,
    // and `pg` says so out loud — "Calling client.query() when the
    // client is already executing a query is deprecated and will be
    // removed in pg@9.0". Every gate here costs several queries
    // (`effectivePermissions` alone is one, `hasAccess` runs four), so
    // running them together put a project page's authorization on a
    // pipe it does not own. Typecheck, lint, unit, dbtests and the build
    // were all green; the e2e run went red across surfaces that have
    // nothing to do with the portal, which is what a shared-connection
    // fault looks like.
    async (tx) => {
      const time = await isAuthorized(tx, actor, "time:view_team");
      // Short-circuited on the cap `loadProject` already resolved, so
      // the extra gate reads happen only for the members who could hold
      // the tab at all — not on every tab of every project for an
      // employee who can never see it.
      const portal = project.caps.managePortal
        ? await hasAccess(tx, membership.tenantId, actor, "project:manage_portal")
        : false;
      // Slice 129 (C106 (c)): the header's New task — all four gates, as
      // the shell's `C` is offered; an archived project takes no new task
      // (the dialog's list leaves it out).
      const newTask =
        project.status !== "ARCHIVED" ? await hasAccess(tx, membership.tenantId, actor, "work_item:create") : false;
      return [time, portal, newTask] as const;
    },
  );

  // Files and Logins answer on all four gates, off the loader's one module read:
  // each closes with its module. Tasks, Milestones and Updates have no condition:
  // every built-in role holds their codes, and each page carries its own gate.
  const tabs = projectTabs(
    base,
    {
      files: project.caps.viewDocuments,
      logins: project.caps.viewCredentials,
      time: canViewTime,
      portal: canManagePortal,
    },
    (tab) => t(`tabs.${tab}`),
  );
  const showSettings = hasProjectSettings(project.caps);

  return (
    <Page width="wide">
      <PageHeader
        breadcrumb={
          // A trail, not a chip: the client's tile stacked directly above
          // the project's own mark and — in a workspace of one client —
          // resolved to the same square twice. The name is the trail.
          <Link
            href={`/clients/${project.client.id}`}
            className="rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {project.client.name}
          </Link>
        }
        title={
          <span className="flex min-w-0 items-center gap-2.5">
            {/* The project's own mark, the same one its rows wear in every
                list — identity should not vanish on the detail page. */}
            <EntityTile id={project.id} name={project.name} size="lg" />
            <span className="num-id shrink-0 font-mono text-base text-muted-foreground">
              {project.key}
            </span>
            <span className="truncate">{project.name}</span>
          </span>
        }
        badges={
          <>
            <StatusBadge domain="projectStatus" value={project.status} />
            {/* Portal state is NOT client-visibility: it gets the brand tone and
                its own glyph so it can never be read as the warm "client can
                see" pill (UI.md §10.4 collision rule). §10.4 specifies a badge
                for portal ON only — "off" is the resting state of every
                project and does not need a chip on every tab. */}
            {project.portalEnabled ? (
              <Badge variant="brand">
                <GlobeIcon aria-hidden="true" />
                {t("portal.on")}
              </Badge>
            ) : null}
            {/* The newest published update's health — a person's call,
                beside the machine's status (UI.md rule 11). Absent until
                the first post is published: an empty chip would be a
                health nobody chose. */}
            {project.health ? <HealthChip value={project.health} /> : null}
            {/* The update schedule (Phase 5 slice 102, C70): staff only, and
                only while the project is ACTIVE with a cadence — the same
                rule the reminder job sends by. Nothing while it is ahead:
                "on schedule" is the resting state. */}
            {project.updateSchedule?.state === "late" ? (
              <Badge variant="caution" data-testid="update-late">
                {t("updates.schedule.lateBadge")}
              </Badge>
            ) : project.updateSchedule?.state === "due" ? (
              <Badge variant="outline" data-testid="update-due">
                {t("updates.schedule.dueBadge")}
              </Badge>
            ) : null}
          </>
        }
        actions={
          project.productionUrl || showSettings || canCreateTask ? (
            <>
              {project.productionUrl ? (
                <Button asChild variant="outline" size="sm">
                  <a href={project.productionUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLinkIcon />
                    {t("overview.openProduction")}
                  </a>
                </Button>
              ) : null}
              {/* What the project is set up with (slice 156): one page, not a card on every visit. */}
              {showSettings ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={`${base}/settings`} data-testid="project-settings-link">
                    <SettingsIcon />
                    {t("settingsPage.link")}
                  </Link>
                </Button>
              ) : null}
              {/* Slice 129 (C106 (c)): the shell's create dialog, this project chosen. */}
              {canCreateTask ? <NewTaskButton /> : null}
            </>
          ) : null
        }
      />
      {project.status === "ARCHIVED" ? (
        <Callout tone="caution" role="status" className="mt-4">
          {t("overview.archivedBanner")}
        </Callout>
      ) : null}
      <TabNav tabs={tabs} className="mt-4" />
      {/* The work surfaces keep their view in the URL (UI.md rule 6),
          and nuqs needs its adapter above every useQueryStates. It is
          mounted HERE rather than at the root because the adapter
          patches history globally: the board and the backlog are the
          only surfaces that use it today, and the portal and ops planes
          should not inherit a patch they never asked for. It moves up
          the tree when /home and /search join. */}
      <NuqsAdapter>
        <div className="mt-6">
          <TasksSwitch base={base} requests={project.waitingRequests} />
          {children}
        </div>
      </NuqsAdapter>
    </Page>
  );
}

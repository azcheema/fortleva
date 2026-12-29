import { PencilIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { listAssignableMembers } from "@/clients/service";
import { AssignmentsPanel } from "@/components/assignments-panel";
import { Place } from "@/components/jump-link";
import { SectionCard, VisibilityBadge } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { requireTenantContext } from "@/members/tenant-context";

import { resolveWeekContext } from "../../time/week-context";
import { assignProjectMemberAction, unassignProjectMemberAction } from "./actions";
import { loadGlance, loadProject } from "./data";
import { OverviewFacts } from "./overview-facts";
import { ProjectAbout } from "./overview-forms";
import { OverviewWaiting } from "./overview-waiting";
import { hasProjectSettings } from "./project-settings";
import { WebsiteSpeedCard } from "./speed-card";

/**
 * THE PROJECT'S FIRST PAGE (slice 156; founder decision C120 (b)): how it is going,
 * then what is waiting and for whom, then what it is — where a form with sixteen
 * fields stood. Three questions, in the order somebody opening a project asks them.
 *
 *  1. At most five facts across the page, each a link (`OverviewFacts`).
 *  2. What waits for the team, and what waits for the client (`OverviewWaiting`).
 *     An archived project owes nobody anything, and has no such card.
 *  3. Beside it, what is looked up and changed as the work goes on: the status, the
 *     lead, the days, the site and the team. What is included and the notes are read
 *     here, and written on the Settings page behind the gear.
 *
 * The order on a phone is the order in the markup; from `xl` the facts about the
 * project stand in a side column, and Google's speed numbers (Phase 6 slice 118,
 * C94 (d)) under what waits. `?device=` picks phones (the default) or computers there.
 */
export default async function ProjectOverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ device?: string }>;
}) {
  const { key } = await params;
  const { device } = await searchParams;
  const project = await loadProject(key);
  const { membership } = await requireTenantContext();
  const [t, tCommon, tSettings, tTeam, tAssign, { prefs, today, timezone }] = await Promise.all([
    getTranslations("projects.overview"),
    getTranslations("common"),
    getTranslations("projects.settingsPage"),
    getTranslations("projects.team"),
    getTranslations("assignments"),
    resolveWeekContext(),
  ]);
  const glance = await loadGlance(project, today);
  const archived = project.status === "ARCHIVED";
  // Both pickers list the same people: who can lead the project, and who can be added to it.
  const members =
    project.caps.edit || project.caps.manageAssignments
      ? await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, listAssignableMembers)
      : [];
  const base = `/projects/${project.key}`;
  const mayEditText = project.caps.edit && !archived;
  const showSettings = hasProjectSettings(project.caps);
  const editText = (anchor: string, what: string) =>
    mayEditText ? (
      <Button asChild variant="ghost" size="xs">
        <Link href={`${base}/settings#${anchor}`} aria-label={t("editNamed", { name: what })}>
          <PencilIcon />
          {tCommon("edit")}
        </Link>
      </Button>
    ) : null;

  const assign = async (memberId: string) => {
    "use server";
    const name = members.find((m) => m.memberId === memberId)?.name ?? "";
    return assignProjectMemberAction(project.id, project.key, memberId, name);
  };
  const unassign = async (memberId: string) => {
    "use server";
    const name = project.assignments.find((m) => m.memberId === memberId)?.name ?? "";
    return unassignProjectMemberAction(project.id, project.key, memberId, name);
  };

  return (
    <div className="flex flex-col gap-6">
      <OverviewFacts project={project} glance={glance} today={today} timeZone={timezone} durationStyle={prefs.durationStyle} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3 xl:grid-rows-[auto_1fr]">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-2">
          {archived ? null : <OverviewWaiting project={project} glance={glance} today={today} timeZone={timezone} />}
          {project.scopeSummary ? (
            <SectionCard title={t("scopeSummary")} actions={editText("scope", t("scopeSummary"))}>
              <p className="text-sm wrap-break-word whitespace-pre-line">{project.scopeSummary}</p>
            </SectionCard>
          ) : null}
          {project.internalNotes || project.hostingNotes ? (
            <SectionCard
              title={t("notes")}
              actions={
                <>
                  <VisibilityBadge value="INTERNAL" />
                  {editText("notes", t("notes"))}
                </>
              }
              contentClassName="flex flex-col gap-3"
            >
              {project.internalNotes ? (
                <p className="text-sm wrap-break-word whitespace-pre-line">{project.internalNotes}</p>
              ) : null}
              {project.hostingNotes ? (
                <div>
                  <h3 className="text-xs text-muted-foreground">{t("hostingNotes")}</h3>
                  <p className="text-sm wrap-break-word whitespace-pre-line">{project.hostingNotes}</p>
                </div>
              ) : null}
            </SectionCard>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6 xl:col-start-3 xl:row-span-2 xl:row-start-1">
          <Place id="about" name={t("about")}>
            <SectionCard title={t("about")} contentClassName="flex flex-col gap-3">
              <ProjectAbout project={project} members={members} />
              {showSettings ? (
                <p className="text-xs text-muted-foreground">
                  {tSettings.rich("elsewhere", {
                    link: (chunks) => (
                      <Link href={`${base}/settings`} className="underline underline-offset-4 hover:text-foreground">
                        {chunks}
                      </Link>
                    ),
                  })}
                </p>
              ) : null}
            </SectionCard>
          </Place>
          <SectionCard id="team" title={tAssign("title")} description={tTeam("description")}>
            <AssignmentsPanel
              assigned={project.assignments}
              members={members}
              canManage={project.caps.manageAssignments && !archived}
              assign={assign}
              unassign={unassign}
              emptyTitle={tTeam("empty")}
              emptyDescription={tTeam("emptyDescription")}
              emptyForbidden={archived ? tTeam("emptyArchived") : tTeam("emptyForbidden")}
            />
          </SectionCard>
        </div>
        {project.caps.viewSpeed ? (
          <div className="min-w-0 xl:col-span-2 xl:row-start-2">
            <WebsiteSpeedCard project={project} device={device === "desktop" ? "DESKTOP" : "PHONE"} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

import { FolderKanbanIcon, PlusIcon } from "lucide-react";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import {
  DataTable,
  EmptyState,
  EntityChip,
  ProgressMeter,
  SectionCard,
  StatusBadge,
} from "@/components/semantic";
import { JumpLink } from "@/components/jump-link";
import { CreateProjectForm } from "@/app/(tenant)/(authed)/projects/create-project-form";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requireTenantContext } from "@/members/tenant-context";
// Off the barrel on purpose: the templates are one feature's service.
import { listTemplateChoices } from "@/modules/work/templates/service";

import { createClientProjectAction } from "../actions";
import { loadClient } from "../data";

/**
 * Projects tab: the client's projects in the actor's scope + inline
 * create (project:create, direct scope). Same columns, same key rail
 * and the same milestone meter as /projects — one table, two entry
 * points, so a project cannot look like two different things.
 */
export default async function ClientProjectsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const client = await loadClient(id);
  if (!client.caps.viewProjects) notFound();
  const t = await getTranslations("clients.projects");
  const tProjects = await getTranslations("projects");
  const format = await getFormatter();
  const canCreate = client.caps.createProject && client.status === "ACTIVE";
  // Slice 124: the templates the form offers, and today in the workspace's zone.
  const { membership, actor } = await requireTenantContext();
  const templates = canCreate
    ? await listTemplateChoices({ tenantId: membership.tenantId, actor })
    : { choices: [], today: "" };

  return (
    <div className="flex flex-col gap-6">
      {client.projects.length === 0 ? (
        <SectionCard>
          {canCreate ? (
            <EmptyState
              variant="empty"
              icon={FolderKanbanIcon}
              title={t("empty")}
              body={t("emptyDescription")}
              action={
                <Button asChild size="sm">
                  <JumpLink to="new-project">
                    <PlusIcon />
                    {tProjects("create.title")}
                  </JumpLink>
                </Button>
              }
            />
          ) : client.caps.createProject ? (
            <EmptyState
              variant="forbidden"
              icon={FolderKanbanIcon}
              title={t("emptyReadOnly")}
              body={t("emptyReadOnlyDescription")}
            />
          ) : (
            <EmptyState
              variant="forbidden"
              title={t("scopedEmpty")}
              body={t("scopedEmptyDescription")}
            />
          )}
        </SectionCard>
      ) : (
        <DataTable scrollLabel={tProjects("title")}>
          <Table>
            <TableHeader>
              <TableRow>
                {/* Fixed in ch of the mono face: the keys are 1-8 characters
                    and must form a straight left edge across every row. */}
                <TableHead priority="medium" className="w-[10ch]">
                  {tProjects("columns.key")}
                </TableHead>
                <TableHead>{tProjects("columns.name")}</TableHead>
                <TableHead>{tProjects("columns.status")}</TableHead>
                <TableHead priority="medium" className="text-right">
                  {tProjects("columns.milestones")}
                </TableHead>
                <TableHead priority="low" className="text-right">
                  {tProjects("columns.updated")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {client.projects.map((p) => (
                <TableRow key={p.id}>
                  <TableCell priority="medium" className="num-id w-[10ch] font-mono text-xs text-muted-foreground">
                    {p.key}
                  </TableCell>
                  {/* The same shape as `/clients` — this cell carried the
                      identical `max-w-[420px]`, and only stayed at 0px of
                      scroll because a client's own project names are
                      shorter than the cap, which made it the control that
                      proved the cap was the floor there. It is the same
                      latent floor, so it gets the same fix — with a 10rem
                      floor rather than `/clients`' 14rem: a floor is all a
                      phone's row can afford beside a wide Swedish status
                      badge. (The key column waits for `medium` since slice
                      155, as on `/projects`: a phone's room is the name's.) */}
                  <TableCell className="min-w-40">
                    <span className="flex w-full min-w-0 items-center contain-inline-size">
                      <EntityChip
                        id={p.id}
                        name={p.name}
                        kind="project"
                        href={`/projects/${p.key}`}
                        className="font-medium"
                      />
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge domain="projectStatus" value={p.status} />
                  </TableCell>
                  <TableCell priority="medium" className="text-right">
                    {p.milestoneTotal === 0 ? (
                      <span className="text-muted-foreground">{"—"}</span>
                    ) : (
                      <ProgressMeter
                        value={p.milestoneDone}
                        total={p.milestoneTotal}
                        label={tProjects("milestonesProgress", {
                          done: p.milestoneDone,
                          total: p.milestoneTotal,
                        })}
                      />
                    )}
                  </TableCell>
                  <TableCell priority="low" className="num text-right text-muted-foreground">
                    {format.dateTime(p.updatedAt, { dateStyle: "medium" })}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataTable>
      )}

      {canCreate ? (
        <SectionCard
          id="new-project"
          title={tProjects("create.title")}
          description={tProjects("create.descriptionForClient")}
        >
          <CreateProjectForm action={createClientProjectAction} forClient={client.id} templates={templates.choices} today={templates.today} />
        </SectionCard>
      ) : null}
    </div>
  );
}

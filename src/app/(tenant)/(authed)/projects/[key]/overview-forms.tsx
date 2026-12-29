"use client";

import { ExternalLinkIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Fragment } from "react";

import { AutoForm } from "@/components/auto-form";
import { Disclosure, InlineEdit, MemberAvatar, StatusBadge } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";
import { withCurrentOption } from "@/lib/inline-edit";
import { isoDate } from "@/lib/server-actions";
import type { ProjectDetail } from "@/projects/service";

import { changeProjectStatusAction, updateProjectAction } from "./actions";
import { PrivateLabel, Prop, PropList } from "./prop";

const STATUSES = ["PLANNED", "ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"] as const;

/** An address beside its own way in. Only a web address is one: where the code is may be written any way. */
function Opens({ href, label, children }: { href: string | null; label: string; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1">{children}</span>
      {href && /^https?:\/\//i.test(href) ? (
        <Button asChild variant="ghost" size="icon-sm">
          <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>
            <ExternalLinkIcon />
          </a>
        </Button>
      ) : null}
    </span>
  );
}

/**
 * ABOUT THE PROJECT, on its Overview (slice 156; C120 (b)): how it stands, who leads
 * it, when it starts and launches, and where the site and its code are — what is
 * looked up and changed while the work goes on. Everything a project is set up with
 * once is on its Settings page instead: one home per control.
 *
 * It reads as text and saves itself (UI.md §5.10). A blank test site or code address
 * waits behind "Add details"; the lead and the days always have their line, "Nobody
 * yet" and "Set date" too, because the page says so when they are missing. Somebody
 * who may not change them sees what there is, and nothing about what there is not.
 *
 * THE STATUS HAS ITS OWN VERB and stands outside the <AutoForm>: a native select in
 * it would post the form as well.
 */
export function ProjectAbout({
  project,
  members,
}: {
  project: ProjectDetail;
  members: { memberId: string; name: string }[];
}) {
  const t = useTranslations("projects.overview");
  const tStatus = useTranslations("projects.status");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const { pending, run } = useRun();
  const archived = project.status === "ARCHIVED";
  const ro = !project.caps.edit || archived;

  // A day stands for itself: written at UTC midnight, read there (never a day earlier west of it).
  const date = (value: Date | null) => (value ? format.dateTime(value, { dateStyle: "medium", timeZone: "UTC" }) : "");
  // From the project, not from the list of people to pick: whoever leads it may
  // have left since, and is still its lead until somebody picks another.
  const lead =
    project.leadMemberId && project.leadName ? { memberId: project.leadMemberId, name: project.leadName } : undefined;

  const lines: { key: string; always?: boolean; filled: boolean; node: React.ReactNode }[] = [
    {
      // Always a line, "Nobody yet" too: it is who hears the client first (C117).
      key: "lead",
      always: true,
      filled: true,
      node: (
        <Prop label={t("lead")}>
          <InlineEdit
            kind="select"
            name="leadMemberId"
            value={project.leadMemberId ?? ""}
            label={t("lead")}
            placeholder={t("leadNone")}
            options={withCurrentOption(
              [{ value: "", label: t("leadNone") }, ...members.map((m) => ({ value: m.memberId, label: m.name }))],
              project.leadMemberId ?? "",
              project.leadName,
            )}
            display={
              lead ? (
                <span className="flex min-w-0 items-center gap-2">
                  <MemberAvatar id={lead.memberId} name={lead.name} size="sm" />
                  <span className="truncate">{lead.name}</span>
                </span>
              ) : undefined
            }
            readOnly={ro}
            className="-ml-2.5"
          />
        </Prop>
      ),
    },
    ...(["startDate", "launchDate"] as const).map((name) => ({
      key: name,
      always: true,
      filled: Boolean(project[name]),
      node: (
        <Prop label={t(name)}>
          <InlineEdit
            kind="date"
            name={name}
            value={isoDate(project[name])}
            label={t(name)}
            placeholder={t("setDate")}
            display={<span className="num">{date(project[name])}</span>}
            readOnly={ro}
            className="-ml-2.5"
          />
        </Prop>
      ),
    })),
    ...([
      { name: "productionUrl", open: "openProduction", always: true },
      { name: "stagingUrl", open: "openStaging", always: false },
      { name: "repoUrl", open: "openRepo", always: false },
    ] as const).map(({ name, open, always }) => ({
      key: name,
      always,
      filled: Boolean(project[name]),
      node: (
        <Prop label={name === "repoUrl" ? <PrivateLabel>{t(name)}</PrivateLabel> : t(name)}>
          <Opens href={project[name]} label={t(open)}>
            <InlineEdit
              kind="text"
              name={name}
              value={project[name] ?? ""}
              label={t(name)}
              placeholder={tCommon("notSet")}
              readOnly={ro}
              inputProps={{ inputMode: "url" }}
              className="-ml-2.5"
            />
          </Opens>
        </Prop>
      ),
    })),
  ];
  const shown = lines.filter((line) => line.filled || (line.always && !ro));
  const rest = ro ? [] : lines.filter((line) => !line.filled && !line.always);

  return (
    <div className="flex flex-col">
      <PropList>
        <Prop label={t("status")}>
          {/* The resting state is the badge every other screen shows for the
              same value — one word, one tone, one silhouette. */}
          <InlineEdit
            kind="select"
            name="status"
            value={project.status}
            label={t("status")}
            placeholder={tStatus("PLANNED")}
            display={<StatusBadge domain="projectStatus" value={project.status} />}
            options={[
              ...STATUSES.map((s) => ({ value: s, label: tStatus(s) })),
              ...(archived ? [{ value: "ARCHIVED", label: tStatus("ARCHIVED") }] : []),
            ]}
            readOnly={ro || pending}
            onCommit={(next) => run(() => changeProjectStatusAction(project.id, project.key, next))}
            className="-ml-2.5"
          />
        </Prop>
      </PropList>
      <AutoForm action={updateProjectAction} className="flex flex-col gap-2">
        <input type="hidden" name="projectId" value={project.id} />
        <input type="hidden" name="projectKey" value={project.key} />
        <PropList>
          {shown.map((line) => (
            <Fragment key={line.key}>{line.node}</Fragment>
          ))}
        </PropList>
        {rest.length > 0 ? (
          <Disclosure label={tCommon("addDetails")} className="-ml-2.5" contentClassName="ml-2.5">
            <PropList>
              {rest.map((line) => (
                <Fragment key={line.key}>{line.node}</Fragment>
              ))}
            </PropList>
          </Disclosure>
        ) : null}
      </AutoForm>
    </div>
  );
}

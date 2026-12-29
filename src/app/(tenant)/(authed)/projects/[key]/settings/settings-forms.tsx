"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { AutoForm } from "@/components/auto-form";
import { InlineConfirm } from "@/components/inline-confirm";
import { Field, InlineEdit, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/components/use-run";
import { ROUNDING_MODES, ROUNDING_STEPS, type RoundingMode, type RoundingRule, type RoundingStep } from "@/modules/invoicing/hours-lines";
import { UPDATE_WEEKDAYS } from "@/modules/work/update-schedule";
import type { ProjectDetail } from "@/projects/service";

import { changeProjectKeyAction, setProjectArchivedAction, setProjectRoundingAction, updateProjectAction } from "../actions";
import { Prop, PropList } from "../prop";

/**
 * WHAT A PROJECT IS SET UP WITH (slice 156; C120 (b)), one small form per card. They
 * stood on the Overview, under the dates and the site, on every visit; now the
 * Overview says how the project is going and these are a page of their own.
 *
 * Every field saves itself and posts itself alone (UI.md §5.10): `updateProjectAction`
 * reads a field that is not there as "not edited", so the cards need not know of each
 * other. Read-only without `project:edit`, and on an archived project.
 */
const CADENCES = ["NONE", "WEEKLY", "BIWEEKLY", "MONTHLY"] as const;
/** The `projects.overview.weekdays.*` key of each ISO weekday an update may fall on (slice 102). */
const WEEKDAY_KEYS = { 1: "mon", 2: "tue", 3: "wed", 4: "thu", 5: "fri" } as const;
/** The minimums a project picks from (minutes; the database takes 1–480). */
const ROUNDING_MINIMUM_CHOICES: readonly number[] = [5, 10, 15, 30, 60, 120];

const isReadOnly = (project: ProjectDetail) => !project.caps.edit || project.status === "ARCHIVED";

/** Whose project it is, for `updateProjectAction`. */
function ProjectForm({ project, children }: { project: ProjectDetail; children: React.ReactNode }) {
  return (
    <AutoForm action={updateProjectAction} className="flex flex-col gap-3">
      <input type="hidden" name="projectId" value={project.id} />
      <input type="hidden" name="projectKey" value={project.key} />
      {children}
    </AutoForm>
  );
}

/** What it is called: the name, the kind of project, and the short name before every task's number. */
export function ProjectNames({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const router = useRouter();
  const ro = isReadOnly(project);
  return (
    <div className="flex flex-col gap-4">
      <ProjectForm project={project}>
        <PropList>
          <Prop label={t("name")}>
            <InlineEdit
              kind="text"
              name="name"
              value={project.name}
              label={t("name")}
              placeholder={t("name")}
              readOnly={ro}
              inputProps={{ required: true }}
              className="-ml-2.5"
            />
          </Prop>
          <Prop label={t("type")}>
            <InlineEdit
              kind="text"
              name="type"
              value={project.type ?? ""}
              label={t("type")}
              placeholder={t("typePlaceholder")}
              readOnly={ro}
              className="-ml-2.5"
            />
          </Prop>
        </PropList>
      </ProjectForm>
      {/* A code that is typed keeps a real field, and its own verb: it moves every address of the project. */}
      {ro ? null : (
        <AutoForm
          action={changeProjectKeyAction}
          onSaved={(r) => {
            if (r.message !== project.key && /^[A-Z][A-Z0-9]{0,7}$/.test(r.message)) {
              router.push(`/projects/${r.message}/settings`);
            }
          }}
        >
          <input type="hidden" name="projectId" value={project.id} />
          <input type="hidden" name="projectKey" value={project.key} />
          <Field label={t("key")} htmlFor="p-key" hint={t("keyHint")}>
            <Input
              id="p-key"
              name="key"
              defaultValue={project.key}
              maxLength={8}
              pattern="[A-Za-z][A-Za-z0-9]{0,7}"
              className="num-id w-40 font-mono uppercase"
            />
          </Field>
        </AutoForm>
      )}
    </div>
  );
}

/** What has been agreed: text that is written and read, so it keeps its control (WORKLIST §3.8). */
export function ProjectScope({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  return (
    <ProjectForm project={project}>
      <Textarea
        aria-label={t("scopeSummary")}
        name="scopeSummary"
        rows={4}
        defaultValue={project.scopeSummary ?? ""}
        readOnly={isReadOnly(project)}
      />
    </ProjectForm>
  );
}

/** INTERNAL-only text (UI.md rule 10; DATA_MODEL §6.5): the card around it carries the badge. */
export function ProjectNotes({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const ro = isReadOnly(project);
  return (
    <ProjectForm project={project}>
      <Field label={t("hostingNotes")} htmlFor="p-hosting" hint={t("hostingHint")}>
        <Textarea id="p-hosting" name="hostingNotes" rows={2} defaultValue={project.hostingNotes ?? ""} readOnly={ro} />
      </Field>
      <Field label={t("internalNotes")} htmlFor="p-notes">
        <Textarea id="p-notes" name="internalNotes" rows={5} defaultValue={project.internalNotes ?? ""} readOnly={ro} />
      </Field>
    </ProjectForm>
  );
}

/** How often the client is told how it is going, on which day, and under which headings. */
export function ProjectUpdateRhythm({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const ro = isReadOnly(project);
  // "Same as the workspace (Weekly check-in)", or "(Fortleva standard)" with none set.
  const layoutDefaultLabel = t("updateLayoutDefault", {
    name: project.updateLayouts.defaultName ?? t("updateLayoutStandard"),
  });
  return (
    <ProjectForm project={project}>
      <PropList>
        <Prop label={t("updateCadence")}>
          <InlineEdit
            kind="select"
            name="updateCadence"
            value={project.updateCadence}
            label={t("updateCadence")}
            placeholder={t("cadences.NONE")}
            options={CADENCES.map((c) => ({ value: c, label: t(`cadences.${c}`) }))}
            readOnly={ro}
            className="-ml-2.5"
          />
        </Prop>
        {/* The day an update is due (Phase 5 slice 102, C70 (b)): Monday to Friday, Friday by
            default — only once there is a cadence, since without one there is nothing to be due. */}
        {project.updateCadence !== "NONE" ? (
          <Prop label={t("updateWeekday")}>
            <InlineEdit
              kind="select"
              name="updateWeekday"
              value={String(project.updateWeekday)}
              label={t("updateWeekday")}
              placeholder={t("weekdays.fri")}
              options={UPDATE_WEEKDAYS.map((d) => ({ value: String(d), label: t(`weekdays.${WEEKDAY_KEYS[d]}`) }))}
              readOnly={ro}
              className="-ml-2.5"
            />
          </Prop>
        ) : null}
        {/* The LAYOUT new updates start from (Phase 5 slice 105, C73 (c)) — only once the
            workspace has one to pick; until then there is nothing to choose. */}
        {project.updateLayouts.choices.length > 0 ? (
          <Prop label={t("updateLayout")}>
            <InlineEdit
              kind="select"
              name="updateTemplateId"
              value={project.updateTemplateId ?? ""}
              label={t("updateLayout")}
              placeholder={layoutDefaultLabel}
              options={[
                { value: "", label: layoutDefaultLabel },
                ...project.updateLayouts.choices.map((c) => ({ value: c.id, label: c.name })),
              ]}
              readOnly={ro}
              className="-ml-2.5"
            />
          </Prop>
        ) : null}
      </PropList>
    </ProjectForm>
  );
}

/** How its hours become money: the currency, whether they are billable, and how an invoice rounds them. */
export function ProjectMoney({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const tCommon = useTranslations("common");
  const ro = isReadOnly(project);
  return (
    <div className="flex flex-col gap-3">
      <ProjectForm project={project}>
        <PropList>
          <Prop label={t("billingCurrency")}>
            <InlineEdit
              kind="text"
              name="billingCurrency"
              value={project.billingCurrency ?? ""}
              label={t("billingCurrency")}
              placeholder={tCommon("notSet")}
              readOnly={ro}
              inputProps={{ maxLength: 3, className: "w-24 uppercase" }}
              fit
              className="-ml-2.5"
            />
          </Prop>
        </PropList>
        <div className="flex items-center gap-2">
          {/* Native, not Radix: <AutoForm> saves on a real change event. */}
          <NativeCheckbox id="p-billable" name="defaultBillable" defaultChecked={project.defaultBillable} disabled={ro} />
          <Label htmlFor="p-billable" className="font-normal">
            {t("defaultBillable")}
          </Label>
        </div>
      </ProjectForm>
      <ProjectRounding project={project} />
    </div>
  );
}

/**
 * HOW THE PROJECT'S HOURS ARE ROUNDED ON INVOICES (Phase 4 slice 110; C75
 * (b), C80 (c), (h)) — OUTSIDE the card's <AutoForm>, on purpose: it is
 * its own verb (`rate:manage_bill`, owners and admins — an admin holds no
 * `project:edit`), and a native select inside the form would also submit the
 * form, which that admin may not save. Each pick commits through
 * `setProjectRoundingAction` with the whole rule; everyone else reads it.
 */
function ProjectRounding({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const { pending, run } = useRun();
  // Read-only while a save is in flight: each pick composes the whole rule from
  // the saved one, and a second pick before the refresh would send a stale rule.
  const ro = !project.caps.manageRounding || project.status === "ARCHIVED" || pending;
  const current = project.invoiceRounding;
  const commit = (next: RoundingRule | null) =>
    run(() => setProjectRoundingAction(project.id, project.key, next));
  return (
    <div data-testid="project-rounding">
      <PropList>
        <Prop label={t("rounding.label")}>
          <InlineEdit
            kind="select"
            name="invoiceRoundingStep"
            value={current ? String(current.stepMinutes) : ""}
            label={t("rounding.label")}
            placeholder={t("rounding.off")}
            options={[
              { value: "", label: t("rounding.off") },
              ...ROUNDING_STEPS.map((s) => ({ value: String(s), label: t("rounding.step", { minutes: s }) })),
            ]}
            readOnly={ro}
            onCommit={(v) =>
              commit(
                v === ""
                  ? null
                  : { stepMinutes: Number(v) as RoundingStep, mode: current?.mode ?? "UP", minimumMinutes: current?.minimumMinutes ?? null },
              )
            }
            className="-ml-2.5"
          />
        </Prop>
        {current ? (
          <>
            <Prop label={t("rounding.modeLabel")}>
              <InlineEdit
                kind="select"
                name="invoiceRoundingMode"
                value={current.mode}
                label={t("rounding.modeLabel")}
                placeholder={t("rounding.modes.UP")}
                options={ROUNDING_MODES.map((m) => ({ value: m, label: t(`rounding.modes.${m}`) }))}
                readOnly={ro}
                onCommit={(v) => commit({ ...current, mode: v as RoundingMode })}
                className="-ml-2.5"
              />
            </Prop>
            <Prop label={t("rounding.minimumLabel")}>
              <InlineEdit
                kind="select"
                name="invoiceRoundingMinimum"
                value={current.minimumMinutes === null ? "" : String(current.minimumMinutes)}
                label={t("rounding.minimumLabel")}
                placeholder={t("rounding.minimumNone")}
                options={[
                  { value: "", label: t("rounding.minimumNone") },
                  ...ROUNDING_MINIMUM_CHOICES.map((m) => ({ value: String(m), label: t("rounding.minimum", { minutes: m }) })),
                  // The current value is always offered (inline-edit's rule), even off the list.
                  ...(current.minimumMinutes !== null && !ROUNDING_MINIMUM_CHOICES.includes(current.minimumMinutes)
                    ? [{ value: String(current.minimumMinutes), label: t("rounding.minimum", { minutes: current.minimumMinutes }) }]
                    : []),
                ]}
                readOnly={ro}
                onCommit={(v) => commit({ ...current, minimumMinutes: v === "" ? null : Number(v) })}
                className="-ml-2.5"
              />
            </Prop>
          </>
        ) : null}
      </PropList>
    </div>
  );
}

/**
 * The page's one irreversible-ish action, in its own card at the foot
 * of the column, at resting weight `outline` — the solid destructive
 * fill is spent on the "Yes" of the question, and nowhere else.
 */
export function ProjectDangerZone({ project }: { project: ProjectDetail }) {
  const t = useTranslations("projects.overview");
  const tCommon = useTranslations("common");
  const { pending, run } = useRun();
  const archived = project.status === "ARCHIVED";
  if (!project.caps.delete) return null;
  return (
    <SectionCard title={tCommon("danger.title")} contentClassName="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {archived ? t("unarchiveHint") : t("archiveHint")}
      </p>
      {archived ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          className="self-start"
          onClick={() => run(() => setProjectArchivedAction(project.id, project.key, false))}
        >
          {t("unarchive")}
        </Button>
      ) : (
        <span className="self-start">
          <InlineConfirm
            label={t("archive")}
            question={t("archiveConfirm")}
            variant="outline"
            tone="danger"
            size="sm"
            pending={pending}
            onConfirm={() => run(() => setProjectArchivedAction(project.id, project.key, true))}
          />
        </span>
      )}
    </SectionCard>
  );
}


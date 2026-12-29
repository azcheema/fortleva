"use client";

import { PlayIcon, SquareIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { Disclosure, Field, SectionCard } from "@/components/semantic";
import { useServerNow } from "@/components/shell/use-server-now";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { secondsSince } from "@/lib/duration";
import { formatDurationClock } from "@/lib/format";

import type { PickerOption, PickerProject } from "./picker-types";
import { useProjectPickerOptions } from "./use-project-picker-options";
import { useTimerCommands } from "./use-timer-commands";

export type RunningView = {
  id: string;
  label: string;
  projectKey: string | null;
  startedAt: string;
  description: string | null;
};

/**
 * The quick start (UI.md rule 9): type what you are doing, optionally pick
 * a project → task → agreement → work type, start. Plain text with no
 * project = an instant (ad-hoc) task (D2). While a timer runs, the card
 * shows it ticking with a Stop button ABOVE the form — the form stays, so
 * starting another timer is one gesture: it auto-stops the running one
 * (same transaction) and the toast offers UNDO.
 */
export function QuickStart({
  running,
  projects,
  workTypes,
  serverNow,
  noticeRequired,
}: {
  running: RunningView | null;
  projects: PickerProject[];
  workTypes: PickerOption[];
  serverNow: string;
  noticeRequired: boolean;
}) {
  const t = useTranslations("time.quickStart");
  // This card draws the running timer from its SERVER props, not the pill's
  // store, so its buttons stay disabled until the revalidated page has
  // landed: every verb — the toast's Undo included — runs inside this
  // card's own transition, which lasts that long (the hook's own `pending`
  // deliberately does not). Without it Stop and "Start another" were live
  // over a card that still showed the old timer.
  const [settling, startSettling] = useTransition();
  const commands = useTimerCommands({ inTransition: startSettling });
  const pending = commands.pending || settling;
  const { stop } = commands;

  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState("");
  const [workItemId, setWorkItemId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [workTypeId, setWorkTypeId] = useState("");
  const [billable, setBillable] = useState<"" | "yes" | "no">("");
  const { options, load } = useProjectPickerOptions(projects);

  // Task + agreement options follow the project (lazy; ids only). Done in
  // the change handler — the dependent selects reset with the project.
  const chooseProject = (next: string) => {
    setProjectId(next);
    setWorkItemId("");
    setServiceId("");
    load(next);
    // As in the form for hours: a tick must not stay in its locked box unseen.
    if (next === "") setBillable("");
  };

  const startTimer = () =>
    commands.start(
      {
        projectId: projectId || null,
        workItemId: workItemId || null,
        serviceId: serviceId || null,
        workTypeId: workTypeId || null,
        description: description.trim() || null,
        billable: billable === "" ? null : billable === "yes",
      },
      // What was sent, and not the next one's words typed since. What stands behind "More
      // choices" goes too: the next timer would take it along, and nobody would see it.
      () => {
        setDescription((now) => (now === description ? "" : now));
        setServiceId((now) => (now === serviceId ? "" : now));
        setWorkTypeId((now) => (now === workTypeId ? "" : now));
        setBillable((now) => (now === billable ? "" : now));
      },
    );

  const canStart = !pending && (projectId !== "" || description.trim() !== "") && !noticeRequired;

  return (
    <SectionCard
      title={running ? t("runningTitle") : t("title")}
      description={running ? running.label : t("description")}
      actions={
        running ? (
          <Button type="button" size="sm" onClick={stop} disabled={pending} data-testid="quick-start-stop">
            <SquareIcon aria-hidden="true" />
            {t("stop")}
          </Button>
        ) : null
      }
    >
      {running ? (
        <div className="mb-4 flex items-baseline gap-3">
          <RunningClock startedAt={running.startedAt} serverNow={serverNow} />
          <span className="text-xs text-muted-foreground">{t(noticeRequired ? "noticeFirst" : "startAnotherHint")}</span>
        </div>
      ) : null}
      <form
        className="grid grid-cols-1 items-end gap-3 md:grid-cols-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (canStart) startTimer();
        }}
      >
        <Field htmlFor="qs-description" label={t("what")} className="md:col-span-2">
          <Input
            id="qs-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("whatPlaceholder")}
            autoComplete="off"
            data-testid="quick-start-description"
          />
        </Field>
        <Field htmlFor="qs-project" label={t("project")} className="md:col-span-2">
          <NativeSelect id="qs-project" value={projectId} onChange={(e) => chooseProject(e.target.value)} data-testid="quick-start-project">
            <option value="">{t("noProject")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.key} · {p.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field htmlFor="qs-task" label={t("task")} className="md:col-span-2">
          <NativeSelect id="qs-task" value={workItemId} onChange={(e) => setWorkItemId(e.target.value)} disabled={!projectId}>
            <option value="">{t("noTask")}</option>
            {options.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <div className="flex items-start gap-3 md:col-span-6">
          <Disclosure label={t("more")} className="min-w-0 flex-1" contentClassName="grid grid-cols-1 items-end gap-3 md:grid-cols-3">
            <Field htmlFor="qs-agreement" label={t("agreement")}>
              <NativeSelect id="qs-agreement" value={serviceId} onChange={(e) => setServiceId(e.target.value)} disabled={!projectId}>
                <option value="">{t("defaultAgreement")}</option>
                {options.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field htmlFor="qs-type" label={t("workType")}>
              <NativeSelect id="qs-type" value={workTypeId} onChange={(e) => setWorkTypeId(e.target.value)}>
                <option value="">{t("noWorkType")}</option>
                {workTypes.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <NativeCheckbox
                checked={billable === "yes"}
                ref={(el) => {
                  if (el) el.indeterminate = billable === "";
                }}
                onChange={(e) => setBillable(e.target.checked ? "yes" : "no")}
                disabled={!projectId}
                aria-label={t("billable")}
              />
              {projectId ? (billable === "" ? t("billableDefault") : t("billable")) : t("adhocNonBillable")}
            </label>
          </Disclosure>
          <Button type="submit" size="sm" disabled={!canStart} data-testid="quick-start-start">
            <PlayIcon aria-hidden="true" />
            {running ? t("startAnother") : t("start")}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

function RunningClock({ startedAt, serverNow }: { startedAt: string; serverNow: string }) {
  const locale = useLocale();
  const elapsed = secondsSince(startedAt, useServerNow(serverNow, true));
  return (
    <p className="num text-3xl font-semibold tabular-nums" data-testid="quick-start-elapsed">
      {formatDurationClock(locale, elapsed)}
    </p>
  );
}

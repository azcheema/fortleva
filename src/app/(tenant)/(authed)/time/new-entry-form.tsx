"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { Disclosure, Field, FormMessage, SectionCard } from "@/components/semantic";
import { notifyTimerChanged } from "@/components/shell/timer-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { useFreshOnReturn } from "@/components/use-fresh-on-return";
import { useReach } from "@/components/use-reach";
import type { FormResult } from "@/lib/server-actions";

import { createEntryAction } from "./actions";
import type { PickerOption, PickerProject } from "./picker-types";
import { useProjectPickerOptions } from "./use-project-picker-options";

/** One choice in three lists: the task and the agreement are the project's. */
const PLACE = ["projectId", "workItemId", "serviceId"];

/** The fields the browser keeps, not React: each is empty again if it still holds what was sent. The day has a rule of its own. */
function clearSent(form: HTMLFormElement, sent: FormData): void {
  for (const el of form.elements) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) continue;
    if (el.type === "hidden" || el.name === "date" || PLACE.includes(el.name) || el.value !== sent.get(el.name)) continue;
    el.value = "";
  }
}

/** Whether somebody has put anything into it: a day that is not the form's own counts too. */
function begun(form: HTMLFormElement, ownDay: string): boolean {
  return [...new FormData(form)].some(([name, value]) => value !== (name === "date" ? ownDay : ""));
}

/**
 * "New entry" (`N` on /time; UI.md rule 9): a finished entry typed in —
 * either a duration ("1h 30m" / "90m" / "1,5") on a date, or a start
 * and end time on a date (past midnight = one row on the start date).
 *
 * Submitted from onSubmit in a transition, NOT as a `<form action>`:
 * React 19 resets a form action's uncontrolled fields when the action
 * settles — on failure too — which wiped a typo'd duration, the note and
 * every select (the standing trap, PLAN.md §0). Here what was sent is
 * cleared by hand, only after success, and what was typed for the next
 * entry meanwhile stays. Billable is tri-state like the quick
 * start: indeterminate = the work type's / project's default decides.
 *
 * ITS DAY GOES ALONG WITH THE WEEK THAT IS SHOWN (slice 158) as long as nothing has been
 * put into it: today while that week has it, else the week's first day. It was today in
 * every week, so hours typed under a week in October went to today, and the list above
 * them went on saying that the week has none. Once somebody has begun, the day is theirs
 * like the rest of it: neither a look at another week nor midnight changes it. In another
 * week it stays as it was sent, for the next one.
 */
export function NewEntryForm({
  week,
  today,
  projects,
  workTypes,
}: {
  week: { from: string; to: string };
  /** Null when the week shown is another one. */
  today: string | null;
  projects: PickerProject[];
  workTypes: PickerOption[];
}) {
  const t = useTranslations("time.newEntry");
  const router = useRouter();
  const reach = useReach();
  const [pending, start] = useTransition();
  const [failure, setFailure] = useState<FormResult | null>(null);
  const [projectId, setProjectId] = useState("");
  const [billable, setBillable] = useState<"" | "yes" | "no">("");
  const { options, load } = useProjectPickerOptions(projects);

  useFreshOnReturn();

  // The form outlives a step to another week, with what is typed in it.
  const { from, to } = week;
  const day = today ?? from;
  const [firstDay] = useState(day);
  const dateRef = useRef<HTMLInputElement>(null);
  /** The day the form itself put there. */
  const ownDay = useRef(day);
  useEffect(() => {
    const date = dateRef.current;
    if (!date?.form || begun(date.form, ownDay.current)) return;
    ownDay.current = day;
    date.value = day;
  }, [day]);

  const chooseProject = (next: string) => {
    setProjectId(next);
    load(next);
    // Without a project it is not billable, and its box is locked: a tick must not stay in it unseen.
    if (next === "") setBillable("");
  };

  const submit = (form: HTMLFormElement) =>
    start(async () => {
      const sent = new FormData(form);
      const r = await reach(() => createEntryAction(sent));
      if (!r.ok) {
        setFailure(r);
        return;
      }
      setFailure(null);
      const now = new FormData(form);
      const asSent = (name: string) => now.get(name) === sent.get(name);
      clearSent(form, sent);
      if (PLACE.every(asSent)) chooseProject("");
      if (asSent("billable")) setBillable("");
      const date = dateRef.current;
      if (date && asSent("date")) {
        // The next one is today's again, and in another week the same day's, if that week has it.
        ownDay.current = today === null && date.value >= from && date.value <= to ? date.value : day;
        date.value = ownDay.current;
      }
      toast.success(r.message);
      notifyTimerChanged();
      router.refresh();
    });

  return (
    <SectionCard title={t("title")} description={t("description")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(e.currentTarget);
        }}
        // Nor does the browser put yesterday's back into it when it loads the page again.
        autoComplete="off"
        className="grid grid-cols-1 items-start gap-3 md:grid-cols-6"
      >
        <Field htmlFor="ne-date" label={t("date")}>
          <Input ref={dateRef} id="ne-date" name="date" type="date" defaultValue={firstDay} required />
        </Field>
        <Field htmlFor="ne-duration" label={t("duration")} hint={t("durationHint")}>
          <Input id="ne-duration" name="duration" placeholder={t("durationPlaceholder")} data-testid="new-entry-duration" />
        </Field>
        <Field htmlFor="ne-start" label={t("start")}>
          <Input id="ne-start" name="start" type="time" />
        </Field>
        <Field htmlFor="ne-end" label={t("end")}>
          <Input id="ne-end" name="end" type="time" />
        </Field>
        <Field htmlFor="ne-project" label={t("project")} className="md:col-span-2">
          <NativeSelect id="ne-project" name="projectId" value={projectId} onChange={(e) => chooseProject(e.target.value)}>
            <option value="">{t("noProject")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.key} · {p.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field htmlFor="ne-task" label={t("task")} className="md:col-span-2">
          <NativeSelect id="ne-task" name="workItemId" disabled={!projectId} defaultValue="">
            <option value="">{t("noTask")}</option>
            {options.items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field htmlFor="ne-description" label={t("note")} className="md:col-span-2">
          <Input id="ne-description" name="description" placeholder={t("notePlaceholder")} data-testid="new-entry-description" />
        </Field>
        <div className="flex items-start gap-3 md:col-span-6">
          {/* "" ⇒ the default decides; "1" / "0" ⇒ explicit (the action maps it to null / true / false). */}
          <input type="hidden" name="billable" value={billable === "" ? "" : billable === "yes" ? "1" : "0"} />
          <Disclosure label={t("more")} className="min-w-0 flex-1" contentClassName="grid grid-cols-1 items-end gap-3 md:grid-cols-3">
            <Field htmlFor="ne-agreement" label={t("agreement")}>
              <NativeSelect id="ne-agreement" name="serviceId" disabled={!projectId} defaultValue="">
                <option value="">{t("defaultAgreement")}</option>
                {options.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field htmlFor="ne-type" label={t("workType")}>
              <NativeSelect id="ne-type" name="workTypeId" defaultValue="">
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
          <Button type="submit" size="sm" disabled={pending} data-testid="new-entry-submit">
            {t("add")}
          </Button>
        </div>
        <FormMessage state={failure} className="md:col-span-6" />
      </form>
    </SectionCard>
  );
}

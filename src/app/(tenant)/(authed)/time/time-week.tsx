"use client";

import { BlendIcon, CircleSlashIcon, ClockAlertIcon, LockIcon, PlayIcon, ReceiptTextIcon, TimerIcon, type LucideIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, useState } from "react";

import { JumpLink } from "@/components/jump-link";
import { DataTable, EmptyState, Field, InlineEdit, RowActions, SectionCard, type RowAction } from "@/components/semantic";
import { notifyTimerChanged } from "@/components/shell/timer-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HIDE_FROM, SHOW_FROM, SPOKEN_BELOW, SPOKEN_FROM } from "@/components/ui/table-rungs";
import { useRun } from "@/components/use-run";
import { canSplitSeconds } from "@/lib/duration";
import { durationInputText, formatDurationSeconds, type DurationStyle } from "@/lib/format";
import type { FormResult } from "@/lib/server-actions";
import { cn } from "@/lib/utils";
import type { EntryBilling } from "@/modules/time/entries";

import { continueEntryAction, deleteEntryAction, splitEntryAction, updateEntryAction } from "./actions";

export type WeekEntryRow = {
  id: string;
  date: string;
  startedAt: string;
  stoppedAt: string | null;
  /** "08:00–09:30" (or "08:00–…" while running) formatted on the SERVER — see the note in TimeWeek. */
  timeLabel: string;
  durationSeconds: number | null;
  label: string;
  projectKey: string | null;
  serviceName: string | null;
  workTypeName: string | null;
  billable: boolean;
  overlaps: boolean;
  needsReview: boolean;
  locked: boolean;
  /** Slice 110: where the hour has been billed — a warning, never a lock (C75 (a), C80 (e)). */
  billing: EntryBilling | null;
  entryMode: "TIMER" | "MANUAL" | "DURATION";
};

/** One thing that is said about an hour, beside its name. */
type RowMark = {
  key: "locked" | "billing" | "overlap" | "review";
  icon: LucideIcon;
  word: string;
  /** What it means, or what follows from it. */
  title: string;
};

/**
 * WHAT IS SAID BESIDE AN HOUR'S NAME takes half of its cell at most, all of it
 * together, so the name has the other half. Each kind had a half of its own, and a
 * week with hours that overlap left a name 30px of the 250 it needs (slice 158).
 *
 * A mark that stands alone is its word. Two are theirs from the `low` rung up, and three
 * are never: this page gives the table 1030px at most, and a third word would leave
 * neither the name nor itself any room. Without its word a mark is its icon; the word is
 * read out, and pointing at it says more. "Overlaps" and "Check" are advice, and a phone
 * goes without. That an hour is locked explains why its row cannot be changed, and where
 * it was billed is a warning (slice 110): both are said at every width, on a phone in
 * words when one is all there is (nobody points at anything there), and the second is the
 * only word that may be cut short.
 */
function RowMarks({ marks }: { marks: readonly RowMark[] }) {
  if (marks.length === 0) return null;
  const advice = (m: RowMark) => m.key === "overlap" || m.key === "review";
  const few = marks.length === 2;
  // One of several, and the only one a phone draws.
  const alone = marks.length > 1 && marks.filter((m) => !advice(m)).length === 1;
  const icon = marks.length === 1 ? "hidden" : cn(alone && SHOW_FROM.medium, few && HIDE_FROM.low);
  const word =
    marks.length === 1
      ? ""
      : alone
        ? few
          ? SPOKEN_FROM.mediumUntilLow
          : SPOKEN_FROM.medium
        : few
          ? SPOKEN_BELOW.low
          : "sr-only";
  return (
    <span
      className={cn(
        "max-w-1/2 shrink-0 items-center gap-1.5 overflow-hidden",
        marks.every(advice) ? SHOW_FROM.medium : "flex",
      )}
    >
      {marks.map((m) => (
        <Badge
          key={m.key}
          variant="outline"
          title={m.title}
          className={cn(m.key === "billing" && "min-w-0 shrink overflow-hidden", advice(m) && SHOW_FROM.medium)}
          data-testid={`entry-${m.key}`}
        >
          <m.icon aria-hidden="true" className={icon} />
          <span className={cn("truncate", word)}>{m.word}</span>
        </Badge>
      ))}
    </span>
  );
}

/**
 * The week grid of My Time (UI.md §3.1, rule 9): every own entry in the
 * range grouped by local date with day and week totals; the duration is
 * read-first and editable inline (own unlocked entries), every row has
 * one-click continue (D6) and a delete behind an inline confirm; overlap
 * (allow + flag), needs-review and locked are badges — locked rows say
 * why (D6 UX) and never mutate. Running entries show live elsewhere.
 *
 * Date and clock labels arrive PRE-FORMATTED from the server (`dayLabels`,
 * `timeLabel`): an `Intl.DateTimeFormat` built here runs once in Node
 * (SSR) and once in the browser (hydration), and the two ICU builds do
 * not always agree on `weekday: "short"` order or separators — React
 * #418 on every visit where they differ (first seen on CI: Node 22 vs
 * Chromium). One formatter, one place, one string.
 */
export function TimeWeek({
  isoWeek,
  current,
  days,
  dayLabels,
  entries,
  durationStyle,
  noticeRequired,
  actions,
}: {
  isoWeek: number;
  /** Today is in it: "This week". Any other has its number, or a week in October said "This week" too (slice 158). */
  current: boolean;
  days: string[];
  /** ISO date → server-formatted heading ("Thu 20 Aug"), built with @/lib/format. */
  dayLabels: Record<string, string>;
  entries: WeekEntryRow[];
  durationStyle: DurationStyle;
  /** Nothing is started before the staff notice has been read: no row offers to go on, and an empty week is not drawn. */
  noticeRequired: boolean;
  /** The card's header verbs (copy last week) — shown with rows and in the empty state alike. */
  actions?: React.ReactNode;
}) {
  const t = useTranslations("time.week");
  const tTime = useTranslations("time");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { pending, run: save } = useRun();

  const run = (fn: () => Promise<FormResult>) =>
    // Either way: a save nobody answered may have gone through.
    save(() => fn().finally(notifyTimerChanged));

  // Slice 110 (C80 (e)): an hour already on an invoice is still edited —
  // never locked (C75 (a)) — and the member is told the invoice does not
  // change: in the badge's title, in the delete question, and in the toast
  // after an edit saves. Billed elsewhere or not to be invoiced says nothing
  // more than its badge: no invoice is involved.
  const billingBadge = (b: EntryBilling): string =>
    b.kind === "invoice"
      ? b.draft
        ? t("badges.onDraft")
        : b.number
          ? t("badges.invoiced", { number: b.number })
          : t("badges.invoicedNoNumber")
      : b.kind === "billedElsewhere"
        ? t("badges.billedElsewhere")
        : t("badges.wontInvoice");
  const billingWarning = (b: EntryBilling | null): string | null =>
    b?.kind !== "invoice"
      ? null
      : b.draft
        ? t("billing.draftWarning")
        : b.number
          ? t("billing.invoicedWarning", { number: b.number })
          : t("billing.invoicedWarningNoNumber");
  const marksOf = (e: WeekEntryRow): RowMark[] => [
    ...(e.locked ? [{ key: "locked" as const, icon: LockIcon, word: t("badges.locked"), title: t("badges.lockedWhy") }] : []),
    ...(e.billing
      ? [
          {
            key: "billing" as const,
            icon: e.billing.kind === "wontInvoice" ? CircleSlashIcon : ReceiptTextIcon,
            word: billingBadge(e.billing),
            title: billingWarning(e.billing) ?? billingBadge(e.billing),
          },
        ]
      : []),
    ...(e.overlaps ? [{ key: "overlap" as const, icon: BlendIcon, word: t("badges.overlap"), title: t("badges.overlapWhy") }] : []),
    ...(e.needsReview ? [{ key: "review" as const, icon: ClockAlertIcon, word: t("badges.review"), title: t("badges.reviewWhy") }] : []),
  ];
  const savedNote = (b: EntryBilling | null): string | null =>
    b?.kind !== "invoice"
      ? null
      : b.draft
        ? t("billing.savedDraft")
        : b.number
          ? t("billing.savedInvoiced", { number: b.number })
          : t("billing.savedInvoicedNoNumber");
  const deleteQuestion = (b: EntryBilling | null): string =>
    b?.kind !== "invoice"
      ? t("actions.confirmDelete")
      : b.draft
        ? t("billing.confirmDeleteDraft")
        : b.number
          ? t("billing.confirmDeleteInvoiced", { number: b.number })
          : t("billing.confirmDeleteInvoicedNoNumber");
  /** An edit of a billed hour: on success, say the invoice does not change — a caution, never a green tick. */
  const edit = (e: WeekEntryRow, fn: () => Promise<{ ok: boolean; message: string }>) =>
    run(async () => {
      const r = await fn();
      const note = savedNote(e.billing);
      return r.ok && note ? { ok: true, message: note, caution: true } : r;
    });

  // "Split…" from a row's menu is answered by ONE in-place form under the
  // table (the settings-rates precedent). Only the row's ID is state: the
  // form always shows the CURRENT row (a refresh that changed or removed
  // it is reflected, never a frozen snapshot), and the form owns its own
  // text so typing does not re-render the grid.
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const splitting = splittingId ? (entries.find((e) => e.id === splittingId) ?? null) : null;
  const submitSplit = (id: string, first: string) =>
    run(async () => {
      const r = await splitEntryAction(id, first);
      if (r.ok) setSplittingId(null);
      return r;
    });

  const fmt = (seconds: number) => formatDurationSeconds(locale, seconds, durationStyle);
  const byDay = new Map<string, WeekEntryRow[]>();
  for (const e of entries) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const weekTotal = entries.reduce((s, e) => s + (e.durationSeconds ?? 0), 0);
  const title = current ? t("title") : t("titleOf", { week: isoWeek });

  if (entries.length === 0) {
    return (
      <SectionCard title={title} actions={actions}>
        <EmptyState
          variant="empty"
          icon={TimerIcon}
          title={t("empty.title", { week: isoWeek })}
          // A timer gives its hours to today, so in any other week the way is the form.
          body={current ? t("empty.body") : t("empty.bodyOther")}
          action={
            <Button asChild size="sm">
              {current ? (
                <JumpLink to="quick-start">{t("empty.action")}</JumpLink>
              ) : (
                <JumpLink to="new-entry">{tTime("newEntryButton")}</JumpLink>
              )}
            </Button>
          }
          className="py-8"
        />
      </SectionCard>
    );
  }

  return (
    <SectionCard
      title={title}
      description={t("total", { total: fmt(weekTotal) })}
      actions={actions}
      contentClassName="p-0"
    >
      <DataTable flush scrollLabel={t("scrollLabel")}>
        <Table>
          <TableHeader>
            <TableRow>
              {/* medium: at 390px the clock range is the column that yields, so the
                  trailing verbs stay inside the table's visible box (UI.md §10.15 1). */}
              <TableHead priority="medium" className="w-[12ch]">{t("columns.time")}</TableHead>
              <TableHead>{t("columns.what")}</TableHead>
              {/* The two that wait, and that nobody edits here. On the `low` rung they left
                  the name 160px, its marks taking half of that: 30px in a window of 1010px
                  (slice 158). Both are cut to their own width, however long the names are. */}
              <TableHead priority="lower" className="w-[16ch]">{t("columns.agreement")}</TableHead>
              <TableHead priority="lower" className="w-[14ch]">{t("columns.type")}</TableHead>
              <TableHead priority="medium" className="w-[10ch]">{t("columns.billable")}</TableHead>
              <TableHead className="w-[10ch] text-right">{t("columns.duration")}</TableHead>
              <TableHead pinned className="w-0 text-right">
                <span className="sr-only">{t("columns.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {days.map((day) => {
              const rows = byDay.get(day) ?? [];
              if (rows.length === 0) return null;
              const dayTotal = rows.reduce((s, e) => s + (e.durationSeconds ?? 0), 0);
              return (
                <Fragment key={day}>
                  {/* One cell spanning every column: a fixed colSpan + a separate total cell
                      assumed all seven columns are visible, and on a phone (four hidden by
                      priority) the total landed past the right edge. */}
                  <TableRow className="bg-muted/40">
                    <TableCell colSpan={7} className="text-xs font-semibold text-muted-foreground">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="uppercase tracking-wide">{dayLabels[day] ?? day}</span>
                        <span className="num">{fmt(dayTotal)}</span>
                      </div>
                    </TableCell>
                  </TableRow>
                  {rows.map((e) => {
                    const running = e.stoppedAt === null;
                    // An hour on a DRAFT invoice's line is not split (its line
                    // is removed first — the service's rule, slice 110); one on
                    // an issued invoice splits, both halves carrying the mark.
                    const onDraft = e.billing?.kind === "invoice" && e.billing.draft;
                    const rowActions: RowAction[] = [
                      // Split: a finished, unlocked row long enough for two whole-minute halves (the service's rule, one helper).
                      ...(e.locked || running || onDraft || !canSplitSeconds(e.durationSeconds)
                        ? []
                        : [{ key: "split", label: t("actions.split"), onSelect: () => setSplittingId(e.id) }]),
                      ...(e.locked
                        ? []
                        : [
                            {
                              key: "delete",
                              label: t("actions.delete"),
                              tone: "danger" as const,
                              confirm: deleteQuestion(e.billing),
                              onSelect: () => run(() => deleteEntryAction(e.id)),
                            },
                          ]),
                    ];
                    return (
                      <TableRow key={e.id} data-testid="time-entry-row" data-entry-id={e.id} className={cn(running && "bg-(--tone-success-bg)/30")}>
                        <TableCell priority="medium" className="num text-muted-foreground">
                          {e.entryMode === "DURATION" ? t("durationOnly") : e.timeLabel}
                        </TableCell>
                        {/* WHAT, the column that pays for the rest: `contain-inline-size` and
                            `w-full` over the cell's floor take it out of the column's
                            intrinsic sizing (UI.md §10.12), so no name and no mark ever
                            widens the table. Ten rem and not the fourteen `/clients`
                            uses: a duration editor and a pinned column with two buttons
                            stand beside it. The name yields and carries its full text as
                            its `title`. It begins with the project's short name
                            (`labelOf`), which used to stand before it once more. */}
                        <TableCell className="min-w-40">
                          <div className="flex w-full min-w-0 items-center gap-1.5 contain-inline-size">
                            <span className="truncate" title={e.label || t("adhoc")}>
                              {e.label || t("adhoc")}
                            </span>
                            <RowMarks marks={marksOf(e)} />
                          </div>
                        </TableCell>
                        <TableCell priority="lower" className="text-muted-foreground">
                          <span className="block truncate contain-inline-size" title={e.serviceName ?? undefined}>{e.serviceName ?? "—"}</span>
                        </TableCell>
                        <TableCell priority="lower" className="text-muted-foreground">
                          <span className="block truncate contain-inline-size" title={e.workTypeName ?? undefined}>{e.workTypeName ?? "—"}</span>
                        </TableCell>
                        <TableCell priority="medium">
                          <InlineEdit
                            kind="select"
                            name={`billable-${e.id}`}
                            value={e.billable ? "yes" : "no"}
                            label={t("columns.billable")}
                            placeholder={t("billable.no")}
                            options={[
                              { value: "yes", label: t("billable.yes") },
                              { value: "no", label: t("billable.no") },
                            ]}
                            readOnly={e.locked || !e.projectKey}
                            density="table"
                            fit
                            onCommit={(next) => edit(e, () => updateEntryAction(e.id, { billable: next === "yes" }))}
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          {running ? (
                            <span className="num text-muted-foreground">{t("badges.running")}</span>
                          ) : (
                            <InlineEdit
                              kind="text"
                              name={`duration-${e.id}`}
                              value={durationInputText(e.durationSeconds ?? 0)}
                              display={<span className="num">{fmt(e.durationSeconds ?? 0)}</span>}
                              label={t("columns.duration")}
                              placeholder={t("durationPlaceholder")}
                              readOnly={e.locked}
                              density="table"
                              fit
                              align="end"
                              inputProps={{ inputMode: "text", pattern: ".*" }}
                              onCommit={(next) => edit(e, () => updateEntryAction(e.id, { durationText: next }))}
                            />
                          )}
                        </TableCell>
                        <TableCell pinned className="text-right">
                          <RowActions
                            label={tCommon("actionsFor", { name: e.label || t("adhoc") })}
                            primary={
                              running || noticeRequired ? undefined : (
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t("actions.continue")}
                                  disabled={pending}
                                  data-testid="entry-continue"
                                  onClick={() =>
                                    run(async () => {
                                      const r = await continueEntryAction(e.id);
                                      return r.ok ? { ok: true, message: t("actions.continued") } : r;
                                    })
                                  }
                                >
                                  <PlayIcon aria-hidden="true" />
                                </Button>
                              )
                            }
                            items={rowActions}
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </DataTable>
      {splitting ? (
        <SplitForm
          key={`${splitting.id}:${splitting.durationSeconds ?? 0}`}
          row={splitting}
          total={fmt(splitting.durationSeconds ?? 0)}
          pending={pending}
          onSubmit={(first) => submitSplit(splitting.id, first)}
          onCancel={() => setSplittingId(null)}
        />
      ) : null}
    </SectionCard>
  );
}

/**
 * The split question, under the table: the first part's length (default
 * half — as input text, the spelling the parser reads back), Split /
 * Cancel. Owns its text so keystrokes re-render only this form; re-keyed
 * by the row and its length, so a refresh that changed the row re-seeds
 * it. No focus grab: the row menu hands focus back to its ⋯ trigger on
 * close (the settings-rates precedent), and Tab reaches the field.
 */
function SplitForm({
  row,
  total,
  pending,
  onSubmit,
  onCancel,
}: {
  row: WeekEntryRow;
  total: string;
  pending: boolean;
  onSubmit: (first: string) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("time.week");
  const tCommon = useTranslations("common");
  const [first, setFirst] = useState(() => durationInputText(Math.max(60, Math.floor((row.durationSeconds ?? 0) / 120) * 60)));
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-t border-border p-4"
      data-testid="split-form"
      onSubmit={(ev) => {
        ev.preventDefault();
        onSubmit(first);
      }}
    >
      <Field htmlFor="split-first" label={t("split.first", { name: row.label || t("adhoc") })} hint={t("split.hint", { total })}>
        <Input id="split-first" value={first} onChange={(ev) => setFirst(ev.target.value)} autoComplete="off" className="w-[12ch]" data-testid="split-first" />
      </Field>
      <Button type="submit" size="sm" disabled={pending || first.trim() === ""} data-testid="split-submit">
        {t("split.submit")}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
        {tCommon("cancel")}
      </Button>
    </form>
  );
}

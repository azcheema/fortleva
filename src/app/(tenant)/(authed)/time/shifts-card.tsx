"use client";

import { ClockIcon, PlusIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { moveKeyboard, Place } from "@/components/jump-link";
import { DataTable, EmptyState, RowActions, SectionCard } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SHOW_FROM } from "@/components/ui/table-rungs";
import { useRun } from "@/components/use-run";
import { cellReach, REST_TRIGGER, restBoxClass } from "@/lib/control-classes";
import { formatDurationSeconds } from "@/lib/format";
import { cn } from "@/lib/utils";

import { deleteShiftAction } from "./actions";
import { ToNotice } from "./notice-gate";
import { SHIFTS_ID, ShiftDialog, type ShiftDialogContext } from "./shift-dialog";
import type { ShiftView } from "./shift-view";

/** The id of a shift's own row on the page. */
const rowOf = (shiftId: string): string => `shift-${shiftId}`;

/**
 * THE MEMBER'S OWN SHIFTS OF THE VIEWED WEEK (slice 145): the rows their
 * working-time statement is made of, each to be put right where it stands, and
 * the place to add one that was never clocked. Theirs alone, the open one
 * included: nobody else's is ever read here (SECURITY.md §9.7.2).
 */
export function ShiftsCard({
  isoWeek,
  shifts,
  day,
  canAdd,
  ...context
}: ShiftDialogContext & {
  isoWeek: number;
  shifts: ShiftView[];
  /** The day a new shift is most likely for: the first of an earlier week. Null is today. */
  day: string | null;
  /** Not before the staff notice has been read: the same gate as clocking in, and an empty card is not drawn then. */
  canAdd: boolean;
}) {
  const t = useTranslations("time.shifts");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { run } = useRun();
  const [at, setAt] = useState<ShiftView | "new" | null>(null);
  const fmt = (seconds: number) => formatDurationSeconds(locale, seconds, context.durationStyle);

  const add = canAdd ? (
    <Button type="button" size="sm" variant="outline" onClick={() => setAt("new")} data-testid="add-shift">
      <PlusIcon aria-hidden="true" />
      {t("add")}
    </Button>
  ) : (
    <ToNotice />
  );

  return (
    <Place id={SHIFTS_ID} name={t("title")}>
      <SectionCard
        title={t("title")}
        description={t("description")}
        actions={shifts.length === 0 ? undefined : add}
        contentClassName={shifts.length === 0 ? undefined : "p-0"}
      >
        {shifts.length === 0 ? (
          <EmptyState
            variant="empty"
            icon={ClockIcon}
            title={t("empty", { week: isoWeek })}
            body={t("emptyBody")}
            action={add}
            className="py-8"
          />
        ) : (
          <DataTable flush scrollLabel={t("scrollLabel")}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[14ch]">{t("columns.day")}</TableHead>
                  <TableHead>{t("columns.time")}</TableHead>
                  <TableHead priority="medium" className="w-[20ch]">{t("columns.breaks")}</TableHead>
                  <TableHead className="w-[12ch] text-right">{t("columns.worked")}</TableHead>
                  <TableHead pinned className="w-0 text-right">
                    <span className="sr-only">{t("columns.actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shifts.map((s) => (
                  <TableRow key={s.id} id={rowOf(s.id)} data-testid="shift-row">
                    <TableCell className="whitespace-nowrap">{s.dayLabel}</TableCell>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        {/* Plain text until it is pointed at, like every other
                            value that can be changed; its times belong together,
                            so it opens the dialog and not a field. */}
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          aria-label={t("change", { day: s.dayLabel, time: s.timeLabel })}
                          onClick={() => setAt(s)}
                          className={cn(REST_TRIGGER, restBoxClass({ density: "table", fit: true }), cellReach({ fit: true }), "num whitespace-nowrap")}
                        >
                          {s.timeLabel}
                        </button>
                        {s.unconfirmed ? (
                          // No room for it on a phone; the banner above asks about the latest of them.
                          <span className={SHOW_FROM.medium}>
                            <Badge variant="outline" title={t("unconfirmedTitle")}>
                              {t("unconfirmed")}
                            </Badge>
                          </span>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell priority="medium" className="text-muted-foreground">
                      {s.lacksBreak ? (
                        <Badge variant="outline" title={t("noBreakTitle")}>
                          {t("noBreak")}
                        </Badge>
                      ) : (
                        <span className="num">{s.breaks.length === 0 ? "—" : fmt(s.breakSeconds)}</span>
                      )}
                    </TableCell>
                    <TableCell className="num text-right">
                      {s.workedSeconds === null ? <span className="text-muted-foreground">{t("open")}</span> : fmt(s.workedSeconds)}
                    </TableCell>
                    <TableCell pinned className="text-right">
                      <RowActions
                        label={tCommon("actionsFor", { name: `${s.dayLabel}, ${s.timeLabel}` })}
                        items={
                          s.end === null
                            ? []
                            : [
                                {
                                  key: "delete",
                                  label: t("delete"),
                                  tone: "danger",
                                  confirm: t("confirmDelete"),
                                  onSelect: () =>
                                    void run(async () => {
                                      const r = await deleteShiftAction(s.id);
                                      // Its row goes with a yes, and when the shift was gone already.
                                      if (r.ok || r.code === "SHIFT_CHANGED") moveKeyboard({ from: rowOf(s.id), to: SHIFTS_ID });
                                      return r;
                                    }),
                                },
                              ]
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DataTable>
        )}
      </SectionCard>
      {at === null ? null : (
        <ShiftDialog {...context} key={at === "new" ? "new" : at.id} shift={at === "new" ? null : at} day={day} onClose={() => setAt(null)} />
      )}
    </Place>
  );
}

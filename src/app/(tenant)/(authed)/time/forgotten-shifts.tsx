"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { moveKeyboard } from "@/components/jump-link";
import { Callout } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";

import { confirmShiftAction } from "./actions";
import { NOTICE_ID } from "./notice-id";
import { SHIFTS_ID, ShiftDialog, type ShiftDialogContext } from "./shift-dialog";
import type { ShiftView } from "./shift-view";

/** The list itself. */
const WAITING_ID = "forgotten-shifts";

/**
 * "WHEN DID YOU STOP WORKING?" (slice 145) — the member's own shifts the system
 * had to close, whatever their day. It stood only in today's strip and only as
 * a question to be said yes to: the shift of whoever forgot to clock out was
 * closed at night, and by the morning there was nothing left to press.
 */
export function ForgottenShifts({
  shifts,
  total,
  noticeRequired,
  shiftsDrawn,
  ...context
}: ShiftDialogContext & {
  shifts: ShiftView[];
  total: number;
  /** The staff notice is still to be read, and stands on the page. */
  noticeRequired: boolean;
  /** The week's Shifts card is on the page. */
  shiftsDrawn: boolean;
}) {
  const t = useTranslations("time.shifts.forgotten");
  const { pending, run } = useRun();
  const [changing, setChanging] = useState<ShiftView | null>(null);
  /** The row goes with its answer, and the keyboard must not go with it: to the ones still waiting, or to what is there next. */
  const focusAfter = total > 1 ? WAITING_ID : shiftsDrawn ? SHIFTS_ID : noticeRequired ? NOTICE_ID : "quick-start";

  return (
    <>
      {shifts.length === 0 ? null : (
        <Callout tone="caution" title={t("title")}>
          <p>{t("body")}</p>
          <ul
            id={WAITING_ID}
            tabIndex={-1}
            aria-label={t("title")}
            className="mt-3 flex scroll-mt-16 flex-col gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            data-testid="forgotten-shifts"
          >
            {shifts.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="min-w-0">
                  {s.dayLabel}
                  {", "}
                  <span className="num whitespace-nowrap">{s.timeLabel}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={t("putInFor", { day: s.dayLabel })}
                    disabled={pending}
                    onClick={() => setChanging(s)}
                  >
                    {t("putIn")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("rightFor", { day: s.dayLabel })}
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const r = await confirmShiftAction(s.id);
                        // Its row goes with a yes, and when the shift was gone already.
                        if (r.ok || r.code === "SHIFT_CHANGED") moveKeyboard({ from: WAITING_ID, to: focusAfter });
                        return r;
                      })
                    }
                  >
                    {t("right")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          {total > shifts.length ? <p className="mt-3">{t("more", { count: total - shifts.length })}</p> : null}
        </Callout>
      )}
      {/* Beside the list, not in it: the list can empty behind it, and what it says would be gone. */}
      {changing ? (
        <ShiftDialog {...context} key={changing.id} shift={changing} focusAfter={focusAfter} onClose={() => setChanging(null)} />
      ) : null}
    </>
  );
}

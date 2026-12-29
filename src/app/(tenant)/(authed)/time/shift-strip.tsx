"use client";

import { CoffeeIcon, LogInIcon, LogOutIcon, PlayIcon } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { JumpLink, moveKeyboard } from "@/components/jump-link";
import { MetricTile, SectionCard } from "@/components/semantic";
import { notifyTimerChanged } from "@/components/shell/timer-pill";
import { useServerNow } from "@/components/shell/use-server-now";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";
import { secondsSince } from "@/lib/duration";
import { formatDurationSeconds, type DurationStyle } from "@/lib/format";
import type { FormResult } from "@/lib/server-actions";

import { clockInAction, clockOutAction, startBreakAction, stopBreakAction } from "./actions";
import { ToNotice } from "./notice-gate";
import { SHIFTS_ID } from "./shift-dialog";

export type ShiftStripShift = {
  id: string;
  startedAt: string;
  stoppedAt: string | null;
  workedSeconds: number | null;
  breaks: { id: string; startedAt: string; stoppedAt: string | null }[];
};

const LINK =
  "rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * The day reconciliation strip (D1; UI.md §3.1 /time): clock in/out and
 * breaks, and today's arithmetic — shift − breaks − tracked = unallocated —
 * from the moment there is a shift to do it with: four noughts and how they are
 * added up told a newcomer nothing (slice 158). Everything here is the member's
 * OWN day (never a colleague's: the never-list). A time that is wrong is put
 * right in the Shifts card below (`shifts-card.tsx`), and one the system closed
 * is asked about above (`forgotten-shifts.tsx`). Live values tick from the
 * server instants with the same skew correction the pill uses.
 */
export function ShiftStrip({
  shiftsToday,
  openShift,
  trackedTodaySeconds,
  runningStartedAt,
  serverNow,
  durationStyle,
  noticeRequired,
  current,
  shiftsDrawn,
}: {
  /** Closed shifts that started today (own). */
  shiftsToday: ShiftStripShift[];
  /** The member's open shift, if any (may have started yesterday). */
  openShift: ShiftStripShift | null;
  /** Σ finished entries today (own). */
  trackedTodaySeconds: number;
  /** The running entry's start, if any. */
  runningStartedAt: string | null;
  serverNow: string;
  durationStyle: DurationStyle;
  /** Nobody clocks in before the staff notice has been read. */
  noticeRequired: boolean;
  /** The page shows the week that has today. In any other the shifts below are not today's. */
  current: boolean;
  /** The Shifts card is on the page, where a time is changed. */
  shiftsDrawn: boolean;
}) {
  const t = useTranslations("time.shift");
  const locale = useLocale();
  const { pending, run: save } = useRun();
  // From another week the way to today's shifts is a step on the same page, to which Next brings
  // the page and not the keyboard, and `<ReachPlace>` goes only to another page's places.
  // Whichever page lands ends the errand: one given up on the way is not run later.
  const onTheWay = useRef(false);
  useEffect(() => {
    if (current && onTheWay.current) moveKeyboard({ from: SHIFTS_ID, to: SHIFTS_ID });
    onTheWay.current = false;
  }, [current, serverNow]);
  const live = openShift !== null || runningStartedAt !== null;
  const nowSrv = useServerNow(serverNow, live);

  const at = (iso: string) => Date.parse(iso);
  const sec = (ms: number) => Math.max(0, Math.floor(ms / 1000));

  const closedSpan = shiftsToday.reduce((s, sh) => s + sec(at(sh.stoppedAt ?? sh.startedAt) - at(sh.startedAt)), 0);
  const closedBreaks = shiftsToday.reduce(
    (s, sh) => s + sh.breaks.reduce((b, br) => b + sec(at(br.stoppedAt ?? sh.stoppedAt ?? sh.startedAt) - at(br.startedAt)), 0),
    0,
  );
  const openSpan = openShift ? secondsSince(openShift.startedAt, nowSrv) : 0;
  const openBreaks = openShift ? openShift.breaks.reduce((b, br) => b + sec((br.stoppedAt ? at(br.stoppedAt) : nowSrv) - at(br.startedAt)), 0) : 0;
  const onBreak = openShift?.breaks.some((b) => b.stoppedAt === null) ?? false;
  const runningSeconds = runningStartedAt ? secondsSince(runningStartedAt, nowSrv) : 0;

  const begun = openShift !== null || shiftsToday.length > 0;
  const shiftSeconds = closedSpan + openSpan;
  const breakSeconds = closedBreaks + openBreaks;
  const trackedSeconds = trackedTodaySeconds + runningSeconds;
  const unallocated = shiftSeconds - breakSeconds - trackedSeconds;
  const fmt = (seconds: number) => formatDurationSeconds(locale, seconds, durationStyle);

  const run = (fn: () => Promise<FormResult>) =>
    // Either way: a save nobody answered may have gone through.
    save(() => fn().finally(notifyTimerChanged));

  return (
    <SectionCard
      title={t("title")}
      description={t(begun ? "description" : "descriptionBefore")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {openShift ? (
            <>
              {onBreak ? (
                <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(() => stopBreakAction())} data-testid="shift-end-break">
                  <PlayIcon aria-hidden="true" />
                  {t("endBreak")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  data-testid="shift-start-break"
                  onClick={() =>
                    run(async () => {
                      const r = await startBreakAction();
                      return r.ok ? { ok: true, message: r.value.stoppedTimerId ? t("breakStartedTimerStopped") : t("breakStarted") } : r;
                    })
                  }
                >
                  <CoffeeIcon aria-hidden="true" />
                  {t("startBreak")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={pending}
                data-testid="shift-clock-out"
                onClick={() =>
                  run(async () => {
                    const r = await clockOutAction();
                    if (!r.ok) return r;
                    const worked = fmt(r.value.workedSeconds);
                    return { ok: true, message: t(r.value.stoppedTimerId ? "clockedOutTimerStopped" : "clockedOut", { worked }) };
                  })
                }
              >
                <LogOutIcon aria-hidden="true" />
                {t("clockOut")}
              </Button>
            </>
          ) : noticeRequired ? (
            <ToNotice />
          ) : (
            <Button type="button" size="sm" disabled={pending} onClick={() => run(() => clockInAction())} data-testid="shift-clock-in">
              <LogInIcon aria-hidden="true" />
              {t("clockIn")}
            </Button>
          )}
        </div>
      }
    >
      {begun ? (
        <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="shift-strip">
          <MetricTile label={t("metrics.shift")} value={fmt(shiftSeconds)} />
          <MetricTile label={t("metrics.breaks")} value={fmt(breakSeconds)} />
          <MetricTile label={t("metrics.tracked")} value={fmt(trackedSeconds)} />
          <MetricTile
            label={unallocated >= 0 ? t("metrics.unallocated") : t("metrics.over")}
            value={fmt(Math.abs(unallocated))}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {!begun ? (
          <span>{t("notYet")}</span>
        ) : openShift ? (
          <Badge variant="outline">{onBreak ? t("status.onBreak") : t("status.clockedIn")}</Badge>
        ) : (
          <Badge variant="outline">{t("status.clockedOut")}</Badge>
        )}
        {!current ? (
          <Link
            href={`/time#${SHIFTS_ID}`}
            className={LINK}
            onNavigate={() => {
              onTheWay.current = true;
            }}
          >
            {t("changeLink")}
          </Link>
        ) : shiftsDrawn ? (
          <JumpLink to={SHIFTS_ID} className={LINK}>
            {t("changeLink")}
          </JumpLink>
        ) : null}
      </div>
    </SectionCard>
  );
}

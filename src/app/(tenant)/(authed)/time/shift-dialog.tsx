"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Callout, Field } from "@/components/semantic";
import { useScopeKeys } from "@/components/shell/use-hotkeys";
import { useNow } from "@/components/shell/use-server-now";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFocusReturn } from "@/components/ui/use-focus-return";
import { useFailureText } from "@/components/use-reach";
import { useTellUpdated } from "@/components/use-tell-updated";
import { isActionRedirect } from "@/lib/action-redirect";
import { whenServerAnswers } from "@/lib/ask-server";
import { localDateString } from "@/lib/duration";
import { formatDurationSeconds, type DurationStyle } from "@/lib/format";
import { isIsoDate } from "@/lib/week";
import { changedShift, lacksBreak, typedShift, type ShiftChange } from "@/modules/time/shift-times";
import { breakSecondsOf } from "@/modules/time/worked";

import { addShiftAction, saveShiftAction } from "./actions";
import { timesOf, type ShiftView } from "./shift-view";

/** Where the keyboard goes once what the dialog was opened from has left the page: the Shifts card (`shifts-card.tsx`). */
export const SHIFTS_ID = "shifts";

/** What every shift control on the page needs to open this dialog. */
export type ShiftDialogContext = {
  /** The zone a new shift is typed in; one that is there keeps its own. */
  timeZone: string;
  serverNow: string;
  durationStyle: DurationStyle;
};

type TypedBreak = { key: string; id: string | null; start: string; end: string };

/**
 * What the fields say that the shift does not: an untouched time is not sent,
 * so it keeps its seconds. But the end of one the system closed always is, the
 * same or another: that is what its member is asked for, and what confirms it.
 */
function changeOf(shift: ShiftView, day: string, start: string, end: string, breaks: readonly TypedBreak[]): ShiftChange {
  const recorded = new Map(shift.breaks.map((b) => [b.id, b]));
  const edits = breaks.flatMap((b): { id?: string; start?: string; end?: string }[] => {
    if (b.id === null) return [{ start: b.start, end: b.end }];
    const was = recorded.get(b.id);
    const edit = {
      ...(b.start === was?.start ? {} : { start: b.start }),
      ...(b.end === was?.end ? {} : { end: b.end }),
    };
    return Object.keys(edit).length === 0 ? [] : [{ id: b.id, ...edit }];
  });
  const removed = shift.breaks.filter((b) => b.end !== null && !breaks.some((typed) => typed.id === b.id)).map((b) => b.id);
  return {
    ...(day === shift.day ? {} : { day }),
    ...(start === shift.start ? {} : { start }),
    ...(shift.end === null || (end === shift.end && !shift.unconfirmed) ? {} : { end }),
    ...(edits.length === 0 ? {} : { breaks: edits }),
    ...(removed.length === 0 ? {} : { removed }),
  };
}

/**
 * A SHIFT PUT RIGHT, OR ONE ADDED (slice 145). What it will come to is worked
 * out as it is typed, by the same rules the server uses, so nobody finds out
 * from a refusal that a break lay outside the day.
 *
 * One the system closed opens with its end EMPTY: the time standing there is
 * the one thing about it that is known to be a guess.
 *
 * Mounted while it is open and only then.
 */
export function ShiftDialog({
  shift,
  day: likely = null,
  focusAfter = SHIFTS_ID,
  timeZone,
  serverNow,
  durationStyle,
  onClose,
}: ShiftDialogContext & {
  /** Null adds one. */
  shift: ShiftView | null;
  /** The day a new one is most likely for, when that is not today. */
  day?: string | null;
  /** Where the keyboard goes once it is saved: the row it was opened from can leave the page. */
  focusAfter?: string;
  onClose: () => void;
}) {
  const t = useTranslations("time.shifts.dialog");
  const tShifts = useTranslations("time.shifts");
  const tCommon = useTranslations("common");
  const tDomain = useTranslations("domainErrors");
  const locale = useLocale();
  const failure = useFailureText();
  const tellUpdated = useTellUpdated();
  const router = useRouter();
  const id = useId();
  const open = shift !== null && shift.end === null;
  const zone = shift?.timeZone ?? timeZone;
  const now = new Date(useNow(serverNow));
  const today = localDateString(now, zone);
  // This computer's clock can be slow, and a shift from just after midnight a day ahead of it.
  const lastDay = shift !== null && shift.day > today ? shift.day : today;

  const [day, setDay] = useState(shift?.day ?? likely ?? today);
  const [start, setStart] = useState(shift?.start ?? "");
  const [end, setEnd] = useState(shift?.unconfirmed ? "" : (shift?.end ?? ""));
  const [breaks, setBreaks] = useState<TypedBreak[]>(() =>
    (shift?.breaks ?? []).flatMap((b) => (b.end === null ? [] : [{ key: b.id, id: b.id, start: b.start, end: b.end }])),
  );
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** A break added or taken away is something filled in, though nothing was typed (`DialogContent`). */
  const [recut, setRecut] = useState(false);

  const startField = useRef<HTMLInputElement | null>(null);
  const endField = useRef<HTMLInputElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  /** A break just added takes the keyboard; the key of the one that has not yet. */
  const added = useRef<string | null>(null);
  const addedSoFar = useRef(0);
  const refused = useRef(false);
  /** The row this was opened from leaves the page, or has left it already: the keyboard goes to `focusAfter`. */
  const rowGoes = useRef(false);
  /** What was pressed to save: it is disabled meanwhile, and gets the keyboard back with a refusal. */
  const pressed = useRef<HTMLElement | null>(null);

  useScopeKeys("modal", [], { exclusive: true });
  const focusReturn = useFocusReturn({
    onOpenAutoFocus: (e) => {
      if (shift === null) return;
      e.preventDefault();
      (shift.unconfirmed ? endField : startField).current?.focus();
    },
    onCloseAutoFocus: (e) => {
      if (!rowGoes.current) return;
      e.preventDefault();
      document.getElementById(focusAfter)?.focus({ preventScroll: true });
    },
  });

  // A date typed digit by digit is a date in the year 202 on its way: the rules are asked once it is a real one.
  const complete = isIsoDate(day) && start !== "" && (open || end !== "") && breaks.every((b) => b.start !== "" && b.end !== "");
  const change = shift === null ? null : changeOf(shift, day, start, end, breaks);
  const put = !complete
    ? null
    : shift === null || change === null
      ? typedShift({ day, start, end, breaks }, { timeZone, now })
      : changedShift(timesOf(shift), change, { timeZone: zone, now });
  const changed = shift === null || shift.unconfirmed || (change !== null && Object.keys(change).length > 0);
  // "Later than now" goes by this computer's clock, which can be slow: the server's has the last word.
  const allowed = put !== null && (put.ok || put.code === "SHIFT_IN_FUTURE");
  const ready = !busy && changed && allowed;

  useEffect(() => {
    if (refusal !== null && !busy) pressed.current?.focus();
  }, [refusal, busy]);

  const edit = (key: string, patch: Partial<Pick<TypedBreak, "start" | "end">>) =>
    setBreaks((rows) => rows.map((b) => (b.key === key ? { ...b, ...patch } : b)));

  /**
   * What was refused can be a page that is behind: it is read again, once there
   * is nothing in here to lose. Nobody pressed for that, so it asks first: with
   * nobody to answer, it would take away the page and what is typed on it. A
   * page from before a new version is the member's to load again, and is told so.
   */
  const close = () => {
    onClose();
    if (!refused.current) return;
    whenServerAnswers((answer) => {
      if (answer === "yes") router.refresh();
      else if (answer === "updated") tellUpdated();
    });
  };

  const save = async () => {
    pressed.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(true);
    setRefusal(null);
    try {
      const r =
        shift === null || change === null
          ? await addShiftAction({ day, start, end, breaks: breaks.map((b) => ({ start: b.start, end: b.end })) })
          : await saveShiftAction(shift.id, change);
      if (!r.ok) {
        refused.current = true;
        if (r.code === "SHIFT_CHANGED") rowGoes.current = true;
        return setRefusal(r.message);
      }
      toast.success(r.message);
      rowGoes.current = true;
      onClose();
    } catch (e) {
      if (!isActionRedirect(e)) setRefusal(failure(e));
    } finally {
      setBusy(false);
    }
  };

  /** What it comes to, or why it cannot be; nothing before every time is there. */
  const outcome = (): string | null => {
    if (put === null) return null;
    if (!put.ok) return tDomain(put.code);
    const { startedAt, stoppedAt, breaks: taken } = put.times;
    if (stoppedAt === null || put.workedSeconds === null) return null;
    const nextDay = localDateString(startedAt, zone) !== localDateString(stoppedAt, zone);
    const time = formatDurationSeconds(locale, put.workedSeconds, durationStyle);
    const warn = lacksBreak((stoppedAt.getTime() - startedAt.getTime()) / 1000, breakSecondsOf(taken, stoppedAt));
    return [t(nextDay ? "workedNextDay" : "worked", { time }), ...(warn ? [tShifts("noBreakTitle")] : [])].join(" ");
  };
  const said = outcome();
  const onBreak = shift?.breaks.find((b) => b.end === null);

  return (
    // Never closed while it saves: a refusal is shown in here and nowhere else.
    <Dialog open onOpenChange={(next) => (next || busy ? undefined : close())}>
      <DialogContent
        {...focusReturn}
        onInteractOutside={(e) => (recut ? e.preventDefault() : undefined)}
        className="max-h-svh overflow-y-auto sm:max-w-md"
        data-testid="shift-dialog"
      >
        <DialogHeader>
          <DialogTitle>{shift === null ? t("addTitle") : t("changeTitle", { day: shift.dayLabel })}</DialogTitle>
          <DialogDescription>{shift === null ? t("addDescription") : t("changeDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          // What was refused is not what stands here any more.
          onChange={() => setRefusal(null)}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void save();
          }}
        >
          <Field htmlFor={`${id}-day`} label={t("day")}>
            <Input id={`${id}-day`} type="date" value={day} max={lastDay} onChange={(e) => setDay(e.target.value)} disabled={busy} required />
          </Field>
          <div className="grid grid-cols-2 items-start gap-3">
            <Field htmlFor={`${id}-start`} label={t("start")}>
              <Input ref={startField} id={`${id}-start`} type="time" value={start} onChange={(e) => setStart(e.target.value)} disabled={busy} required />
            </Field>
            {open ? null : (
              <Field htmlFor={`${id}-end`} label={t("end")}>
                <Input ref={endField} id={`${id}-end`} type="time" value={end} onChange={(e) => setEnd(e.target.value)} disabled={busy} required />
              </Field>
            )}
          </div>
          {open || (shift?.unconfirmed && shift.end !== null) ? (
            <p className="text-sm text-muted-foreground">{open ? t("stillOpen") : t("closedAt", { time: shift?.end ?? "" })}</p>
          ) : null}
          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1.5 text-sm font-medium">{t("breaks")}</legend>
            {breaks.map((b, i) => (
              <div key={b.key} className="flex items-center gap-2" data-testid="shift-break">
                <Input
                  ref={(el) => {
                    if (el === null || added.current !== b.key) return;
                    added.current = null;
                    el.focus();
                  }}
                  type="time"
                  aria-label={t("breakStart", { number: i + 1 })}
                  value={b.start}
                  onChange={(e) => edit(b.key, { start: e.target.value })}
                  disabled={busy}
                  required
                />
                <span aria-hidden="true" className="text-muted-foreground">
                  {"–"}
                </span>
                <Input
                  type="time"
                  aria-label={t("breakEnd", { number: i + 1 })}
                  value={b.end}
                  onChange={(e) => edit(b.key, { end: e.target.value })}
                  disabled={busy}
                  required
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("removeBreak", { number: i + 1 })}
                  disabled={busy}
                  onClick={() => {
                    setRecut(true);
                    setRefusal(null);
                    setBreaks((rows) => rows.filter((row) => row.key !== b.key));
                    addButton.current?.focus();
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </div>
            ))}
            {onBreak ? <p className="text-sm text-muted-foreground">{t("onBreak", { time: onBreak.start })}</p> : null}
            <Button
              ref={addButton}
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={busy}
              onClick={() => {
                addedSoFar.current += 1;
                const key = `new-${addedSoFar.current}`;
                added.current = key;
                setRecut(true);
                setRefusal(null);
                setBreaks((rows) => [...rows, { key, id: null, start: "", end: "" }]);
              }}
            >
              <PlusIcon aria-hidden="true" />
              {t("addBreak")}
            </Button>
          </fieldset>
          {/* Always there, so that what appears in it is read out. */}
          <p aria-live="polite" className="min-h-5 text-sm text-foreground" data-testid="shift-outcome">
            {said === refusal ? null : said}
          </p>
          {refusal ? (
            <Callout tone="danger" role="alert">
              {refusal}
            </Callout>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close} disabled={busy}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={!ready}>
              {busy ? t("saving") : shift === null ? t("addTitle") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

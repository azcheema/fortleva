"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Callout } from "@/components/semantic";
import { Field, Pending } from "@/components/semantic/field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useFailureText } from "@/components/use-reach";
import { isActionRedirect } from "@/lib/action-redirect";
import type { ShownPayment } from "@/modules/invoicing";

import { markInvoicePaidAction } from "../actions";
import { DOWNLOAD_PDF_ID } from "./issue-dialog";

/** The note's limit (the database's CHECK). */
const NOTE_MAX = 500;

/**
 * MARK AS PAID… (Phase 4 slice 109; founder decision C79 (d)) — an unpaid
 * invoice marked paid by hand: the day the money arrived (today in the
 * workspace's zone to start with; never after it) and, optionally, the
 * agency's own note — the bank's reference, "USD 15 short, bank fee". The
 * client's portal then says Paid; the note is the team's only.
 *
 * Once marked, the trigger is gone from the re-rendered page, so focus goes to
 * Download PDF — never to <body>.
 *
 * Slice 111b (its design review's L9): a day on or before the newest booked
 * year end says so — the next bookkeeping file books the payment into a
 * year the accountant may have closed.
 *
 * Slice 140 (C116): a corrected copy may count the payment the client made for
 * the invoice it corrects. When that covers this one nothing more came in, so
 * there is no day to ask for (`coveredOn`); otherwise the day is when the rest
 * arrived. The box starts TICKED, as in the issue dialog: the page has just
 * said the client has paid, and one press on a dialog that took it for new
 * money would record the same payment twice. The exception — all of it was paid
 * back — is in its hint. What was said goes back with the save, which is
 * refused when it no longer holds.
 *
 * Where the client has paid with money this one can NOT be paid with, there is
 * no box, and the dialog says so (`earlier`): the day it asks for is another
 * payment's.
 */
export function PaidDialog({
  invoiceId,
  displayNumber,
  today,
  closedYear,
  counted,
  earlier,
}: {
  invoiceId: string;
  displayNumber: string;
  today: string;
  /** The newest booked year end (`YYYY-MM-DD`) and how the page prints it, or null. */
  closedYear: { day: string; label: string } | null;
  /**
   * Slice 140: the payment of the invoice this one corrects, already worded.
   * Days `YYYY-MM-DD`, as the page prints an invoice's.
   */
  counted: {
    readonly number: string;
    readonly amount: string;
    readonly day: string;
    /** The same as it goes back with the save — with the day this one is then paid on, when the payment covers it. */
    readonly shown: ShownPayment;
    /** What was paid beyond this one's total, already worded; null when nothing was. */
    readonly rest: string | null;
    /** What is still to come of this one, already worded; null when the payment covers it. */
    readonly left: string | null;
  } | null;
  /** Slice 140: a payment standing behind this one that it can't be paid with, as the page says it; null when there is none. */
  earlier: React.ReactNode;
}) {
  const t = useTranslations("invoices.payment");
  const tCommon = useTranslations("common");
  const failure = useFailureText();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paidOn, setPaidOn] = useState(today);
  const [note, setNote] = useState("");
  const [countIt, setCountIt] = useState(true);
  const count = counted !== null && countIt;
  // Nothing more came in: no day to ask for (the server's rule too).
  const coveredOn = count ? counted.shown.coveredOn : null;
  const day = coveredOn ?? paidOn;
  const earlierId = `paid-earlier-${invoiceId}`;
  const triggerRef = useRef<HTMLButtonElement>(null);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await markInvoicePaidAction(invoiceId, day, note.trim() === "" ? null : note, count ? counted.shown : null);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setOpen(false);
    } catch (e) {
      if (isActionRedirect(e)) return;
      toast.error(failure(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setPaidOn(today);
          setNote("");
          setCountIt(true);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button ref={triggerRef} type="button" size="sm" variant="outline" data-testid="paid-open">
          {t("button")}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="sm:max-w-md"
        data-testid="paid-dialog"
        onCloseAutoFocus={(event) => {
          if (triggerRef.current?.isConnected) return;
          event.preventDefault();
          document.getElementById(DOWNLOAD_PDF_ID)?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title", { number: displayNumber })}</DialogTitle>
          <DialogDescription>{coveredOn ? t("bodyCovered") : t("body")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(ev) => void submit(ev)} className="flex flex-col gap-3" aria-label={t("formLabel")}>
          {earlier ? (
            <div id={earlierId} data-testid="paid-earlier">
              <Callout tone="caution">{earlier}</Callout>
            </div>
          ) : null}
          {counted ? (
            <label className="flex items-start gap-2 text-sm">
              <NativeCheckbox className="mt-0.5" checked={countIt} onChange={(ev) => setCountIt(ev.target.checked)} data-testid="paid-count-payment" />
              <span className="flex min-w-0 flex-col">
                <span>{t("withOriginal", { number: counted.number })}</span>
                <span className="text-xs text-muted-foreground">
                  {/* What was paid, always; what follows from it, while it is ticked. */}
                  {[
                    counted.left === null
                      ? t("withOriginalCovers", { amount: counted.amount, day: counted.day })
                      : t("withOriginalMore", { amount: counted.amount, day: counted.day }),
                    ...(coveredOn !== null ? [t("withOriginalOn", { coveredOn })] : []),
                    ...(count && counted.left !== null ? [t("withOriginalLeft", { left: counted.left })] : []),
                    ...(count && counted.rest !== null ? [t("withOriginalLess", { rest: counted.rest })] : []),
                    t("withOriginalUntick"),
                  ].join(" ")}
                </span>
              </span>
            </label>
          ) : null}
          {coveredOn ? null : (
            <Field label={count ? t("paidOnRest") : t("paidOn")} htmlFor={`paid-on-${invoiceId}`}>
              <Input
                id={`paid-on-${invoiceId}`}
                type="date"
                value={paidOn}
                max={today}
                onChange={(ev) => setPaidOn(ev.target.value)}
                required
                className="w-44"
                data-testid="paid-on"
              />
            </Field>
          )}
          {closedYear && day !== "" && day <= closedYear.day ? (
            <p className="text-sm text-muted-foreground" data-testid="paid-closed-year">
              {coveredOn ? t("closedYearCovered", { day: closedYear.label }) : t("closedYear", { day: closedYear.label })}
            </p>
          ) : null}
          <Field label={t("note")} htmlFor={`paid-note-${invoiceId}`} hint={t("noteHint")}>
            <Textarea
              id={`paid-note-${invoiceId}`}
              value={note}
              onChange={(ev) => setNote(ev.target.value)}
              maxLength={NOTE_MAX}
              rows={2}
              data-testid="paid-note"
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={busy} aria-describedby={earlier ? earlierId : undefined} data-testid="paid-confirm">
              {busy ? <Pending label={tCommon("loading")} /> : t("confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

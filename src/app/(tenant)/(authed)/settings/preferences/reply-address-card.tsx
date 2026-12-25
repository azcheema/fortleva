"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

import { Callout, Field } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFocusReturn } from "@/components/ui/use-focus-return";
import { useRun } from "@/components/use-run";
import type { ReplyAddressSettings } from "@/notify/reply-address";

import {
  cancelReplyAddressRequestAction,
  removeReplyAddressAction,
  requestReplyAddressAction,
} from "./actions";

/**
 * WHERE REPLIES TO THE WORKSPACE'S MAIL GO (Phase 5 slice 100; founder
 * decision C68 (c), (f), (i)). Reads as a sentence first — where replies go
 * NOW — and then, for `settings:edit`, the one way to change it: type an
 * address and Fortleva mails it a link; nothing changes until somebody
 * holding that mailbox confirms, which the card says while it waits, and
 * every owner is told when it does.
 *
 * The address field is controlled and sent from a submit handler, not a
 * `<form action>` (React 19 resets a form around its action, AGENTS.md); it
 * is cleared only when the server agreed. Every answer is a typed result,
 * toasted — a refusal never looks like a revert. "Stop using this address"
 * asks first: replies go back to the owner's own address at once.
 */
export function ReplyAddressCard({
  settings,
  editable,
}: {
  settings: ReplyAddressSettings;
  /** `settings:edit` — may ask for, cancel and remove an address. */
  editable: boolean;
}) {
  const t = useTranslations("settings.preferences.replies");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const [email, setEmail] = useState("");
  const { pending, run } = useRun();
  const [removing, setRemoving] = useState(false);
  const focusReturn = useFocusReturn();
  const strong = (chunks: React.ReactNode) => <strong className="font-medium text-foreground">{chunks}</strong>;
  const day = (d: Date) => format.dateTime(d, { dateStyle: "medium" });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    run(() => requestReplyAddressAction(email), () => setEmail(""));
  };

  return (
    <div className="flex flex-col gap-4" data-testid="reply-address">
      <p className="text-sm text-muted-foreground" data-testid="reply-address-now">
        {settings.confirmed
          ? t.rich("nowConfirmed", { email: settings.confirmed.email, date: day(settings.confirmed.confirmedAt), strong })
          : settings.ownerEmail
            ? t.rich("nowOwner", { email: settings.ownerEmail, strong })
            : t("nowNone")}
      </p>

      {settings.pending ? (
        <Callout tone="info">
          <span data-testid="reply-address-pending">
            {t.rich("waiting", { email: settings.pending.email, date: day(settings.pending.expiresAt), strong })}
          </span>
          {editable ? (
            <span className="mt-2 block">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => run(() => cancelReplyAddressRequestAction())}
              >
                {t("cancel")}
              </Button>
            </span>
          ) : null}
        </Callout>
      ) : null}

      {editable ? (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field htmlFor="reply-address-email" label={t("label")} hint={t("hint")}>
            <Input
              id="reply-address-email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={pending}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || email.trim() === ""}>
              {t("send")}
            </Button>
            {settings.confirmed ? (
              <Button type="button" variant="ghost" disabled={pending} onClick={() => setRemoving(true)}>
                {t("remove")}
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}

      <Dialog open={removing} onOpenChange={(open) => (pending ? null : setRemoving(open))}>
        <DialogContent {...focusReturn} className="sm:max-w-md" data-testid="reply-address-remove-confirm">
          <DialogHeader>
            <DialogTitle>{t("removeTitle")}</DialogTitle>
            <DialogDescription>
              {settings.ownerEmail ? t("removeBody", { email: settings.ownerEmail }) : t("removeBodyNone")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setRemoving(false)} disabled={pending}>
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => run(() => removeReplyAddressAction(), () => setRemoving(false))}
            >
              {t("removeSubmit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import type { Approver } from "@/clients/approvers";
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
import { returnFocusTo, useFocusReturn } from "@/components/ui/use-focus-return";
import { useFailureText } from "@/components/use-reach";
import { isActionRedirect } from "@/lib/action-redirect";
import type { VersionSeen } from "@/projects/versions";

import { requestVersionSignoffAction } from "../actions";

/** What the dialog needs to know about the project; null where the client cannot be asked at all. */
export type AskContext = {
  readonly clientId: string;
  readonly approvers: readonly Approver[];
  /** The project's own addresses: where a version stands before its launch, and after it. */
  readonly stagingUrl: string | null;
  readonly productionUrl: string | null;
  /** Whether this workspace mails its clients about what waits for them. */
  readonly mailed: boolean;
};

/** What there is to do after these is in the row behind the dialog: they have been asked, or have answered. */
const NOT_IN_HERE: ReadonlySet<string> = new Set(["SIGNOFF_ALREADY_REQUESTED", "SIGNOFF_ALREADY_APPROVED", "SIGNOFF_ALREADY_ANSWERED"]);

/**
 * WHAT THE CLIENT WILL SEE, AND WHO CAN ANSWER, SHOWN BEFORE THEY ARE ASKED
 * (slice 152). A version is the team's own until it is launched; this question
 * puts its name, its title and its notes in the client's portal, so the member
 * reads them here as the client will. What stood here goes with the question: had
 * a colleague changed it meanwhile, it is refused, and the new words are here to
 * read. A client with nobody who may answer is
 * said here too: the question would wait for ever, and look like a client who
 * does not reply.
 */
export function AskApprovalDialog({
  projectKey,
  versionId,
  seen,
  shipped,
  ask,
  afterwards,
  onClose,
}: {
  projectKey: string;
  versionId: string;
  /** What the row says now, and which answer of the client's it shows: drawn anew when a refusal has changed it. */
  seen: VersionSeen;
  shipped: boolean;
  ask: AskContext;
  /** Takes the focus once they are asked, or prove to have been: always in the page. */
  afterwards: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const t = useTranslations("projects.timeline.ask");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const failure = useFailureText();
  const done = useRef(false);
  const focusReturn = useFocusReturn({
    onCloseAutoFocus: (event) => {
      if (!done.current || afterwards.current === null) return;
      event.preventDefault();
      returnFocusTo(afterwards.current);
    },
  });
  const linkId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState((shipped ? ask.productionUrl : ask.stagingUrl) ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = ask.approvers.filter((a) => !a.invited).map((a) => a.name);
  const invited = ask.approvers.filter((a) => a.invited).map((a) => a.name);
  const nothingToLookAt = !seen.title && !seen.releaseNotes && link.trim() === "";

  // A refusal is most often about the address.
  useEffect(() => {
    if (refusal !== null && !busy) field.current?.focus();
  }, [refusal, busy]);

  const send = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const r = await requestVersionSignoffAction(versionId, projectKey, seen, link);
      if (!r.ok && !NOT_IN_HERE.has(r.code ?? "")) return setRefusal(r.message);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
      done.current = true;
      onClose();
    } catch (e) {
      if (!isActionRedirect(e)) setRefusal(failure(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Never closed while it asks: a refusal is shown in here and nowhere else.
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent {...focusReturn} className="max-h-svh overflow-y-auto sm:max-w-lg" data-testid="ask-approval">
        <DialogHeader>
          <DialogTitle>{t("title", { version: seen.version })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void send();
          }}
          // The Enter that opened the dialog goes on repeating while it is held
          // down, in the field it finds here: it must not send what nobody has read.
          onKeyDown={(e) => {
            if (e.repeat && e.key === "Enter") e.preventDefault();
          }}
        >
          <div data-slot="ask-preview" className="flex flex-col gap-1 rounded-md border border-border p-3">
            <span className="text-sm font-medium wrap-anywhere text-foreground">
              {t("named", { version: seen.version })}
              {seen.title ? ` · ${seen.title}` : null}
            </span>
            {seen.releaseNotes ? (
              <p className="text-sm whitespace-pre-wrap text-muted-foreground">{seen.releaseNotes}</p>
            ) : null}
          </div>
          <Field label={t("link")} htmlFor={linkId} hint={t("linkHint")}>
            <Input
              id={linkId}
              ref={field}
              inputMode="url"
              autoComplete="off"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              readOnly={busy}
            />
          </Field>
          {nothingToLookAt ? <Callout tone="info">{t("nothing")}</Callout> : null}
          {ask.approvers.length === 0 ? (
            <Callout tone="caution">
              <span data-testid="ask-nobody">
                {t.rich("nobody", {
                  link: (chunks) => (
                    <Link href={`/clients/${ask.clientId}/contacts`} className="underline underline-offset-4">
                      {chunks}
                    </Link>
                  ),
                })}
              </span>
            </Callout>
          ) : (
            <div data-testid="ask-who" className="flex flex-col gap-1 text-sm text-muted-foreground">
              {ready.length > 0 ? <p>{t("who", { names: format.list(ready) })}</p> : null}
              {invited.length > 0 ? <p>{t("whoInvited", { names: format.list(invited) })}</p> : null}
              {ready.length > 0 && ask.mailed ? <p>{t("mailed")}</p> : null}
            </div>
          )}
          {refusal ? (
            <Callout tone="danger" role="alert">
              {refusal}
            </Callout>
          ) : null}
          <DialogFooter>
            {/* Never `disabled` while it asks: the pressed one has the focus, and would drop it to the page behind. */}
            <Button type="button" variant="ghost" onClick={() => (busy ? undefined : onClose())} aria-disabled={busy}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" aria-disabled={busy}>
              {busy ? t("submitting") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

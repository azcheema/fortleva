"use client";

import { useTranslations } from "next-intl";

import { ActionForm } from "@/components/action-form";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useFormAction } from "@/components/use-reach";

import { declineLoginAskAction } from "./actions";

/**
 * "WE DON'T HAVE THIS" (Phase 3V slice 98; founder decision C66 (c)) — the
 * contact the agency asked says they cannot send it, with an optional note
 * the agency's team reads. Either answer closes the ask; the team is told.
 *
 * Success redirects from the server (`?declined=1`); a refusal keeps the
 * note.
 */
export function DeclineAskForm({ askId }: { askId: string }) {
  const t = useTranslations("portal.sendLogin.decline");
  const [state, action, pending] = useFormAction(declineLoginAskAction);

  return (
    <ActionForm
      action={action}
      answer={state}
      saved="keep"
      className="flex flex-col gap-3"
      data-testid="decline-ask-form"
    >
      <input type="hidden" name="askId" value={askId} />
      <Field label={t("note")} htmlFor="decline-note" hint={t("noteHint")}>
        <Textarea id="decline-note" name="note" rows={2} maxLength={500} disabled={pending} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? t("sending") : t("submit")}
        </Button>
        {state && !state.ok ? <FormMessage state={state} /> : null}
      </div>
    </ActionForm>
  );
}

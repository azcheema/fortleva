"use client";

import { useTranslations } from "next-intl";

import { AUTH_CONTROL } from "@/app/(tenant)/login/auth-shell";
import { ActionForm } from "@/components/action-form";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormAction } from "@/components/use-reach";

import { acceptPortalInviteAction } from "./actions";

/**
 * A PASSWORD AND NOTHING ELSE (founder decision, 2026-09-23). No name,
 * no title, no telephone number. The `Contact` row is a record the
 * agency owns, and an invitee correcting their own title on it would be
 * the first write a contact ever makes to a member-owned field — the
 * name and address on this page were recorded by the member who added
 * them, and are shown above this form precisely so the reader can see
 * whose invitation they are holding.
 *
 * A REFUSAL KEEPS BOTH FIELDS (`<ActionForm>`). This form's failures are a
 * mistyped confirmation and a password one character short, and nobody
 * can fix typing that has vanished under the message about it. A press
 * nobody answered may have set the password, and the invitation works
 * once: the sentence sends the reader to sign in, which is right below.
 *
 * NO TOAST, AND THE REASON IS NOT THE ONE THIS COMMENT FIRST GAVE. It
 * said Sonner is mounted on the member app's shell and not the portal's,
 * which is simply false — `<Toaster>` is in the ROOT layout
 * (`src/app/layout.tsx`), above all three route groups — and a fresh
 * review caught it.
 *
 * The real reason is that a refusal on this form belongs BESIDE the
 * fields it is about: "the two passwords are not the same" is a note on
 * the second box, and a message that floats into a corner of the screen
 * for four seconds is the wrong place to say it. Success needs no
 * message at all — the action redirects and the contact is simply in.
 *
 * The bounds come from the instance that enforces them, handed down by
 * the page, so the browser's own check and the service's are the same
 * number rather than two literals that can drift.
 */
export function AcceptInviteForm({
  token,
  minLength,
  maxLength,
}: {
  token: string;
  minLength: number;
  maxLength: number;
}) {
  const t = useTranslations("auth.portalInvite");
  const [state, action, pending] = useFormAction(acceptPortalInviteAction);
  const unsure = state !== null && "unreached" in state && state.unreached !== "updated";

  return (
    <ActionForm action={action} answer={state} saved="keep" className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      <Field label={t("password")} htmlFor="invite-password" hint={t("passwordHint", { min: minLength })}>
        <Input
          id="invite-password"
          name="password"
          type="password"
          required
          minLength={minLength}
          maxLength={maxLength}
          autoComplete="new-password"
          className={AUTH_CONTROL}
          disabled={pending}
        />
      </Field>
      <Field label={t("confirm")} htmlFor="invite-confirm">
        <Input
          id="invite-confirm"
          name="confirm"
          type="password"
          required
          minLength={minLength}
          maxLength={maxLength}
          autoComplete="new-password"
          className={AUTH_CONTROL}
          disabled={pending}
        />
      </Field>
      <Button type="submit" size="lg" className="mt-2 w-full" disabled={pending}>
        {pending ? t("submitting") : t("submit")}
      </Button>
      <FormMessage state={unsure ? { ok: false, message: t("unreachable") } : state} />
    </ActionForm>
  );
}

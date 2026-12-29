"use client";

import { SendIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import type { MfaRemedy } from "@/authz/errors";
import { ActionForm } from "@/components/action-form";
import { FactorCodeInput } from "@/components/factor-code-input";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormAction } from "@/components/use-reach";
import { useRefusedCode } from "@/components/use-refused-code";

import { inviteMemberAction, type InviteFormState } from "./actions";

/**
 * One composed form: address, then the roles that address will arrive
 * with. The roles sit in their own bordered group rather than loose
 * checkboxes, because "which permissions am I handing out" is the
 * consequential half of an invitation and should read as one decision.
 * Each says under its name what it is for (slice 158): "Manager or Admin?" was
 * a question only the roles page could answer, code by code.
 *
 * A role with protected powers takes a fresh code, asked for here and only
 * while such a role is ticked: `factor` is what this member would be asked for
 * when the page was drawn, and every answer replaces it — also what the page
 * knew of the roles, when one has been given such a power since. What an answer
 * asked for was about the roles ticked then, so a changed tick puts it away.
 */
export function InviteForm({
  roles,
  factor,
  enrolHref,
}: {
  roles: { id: string; name: string; what: string | null; guarded: boolean }[];
  factor: MfaRemedy | null;
  enrolHref: string;
}) {
  const t = useTranslations("members.invite");
  const [state, action, pending] = useFormAction(inviteMemberAction);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // The last answer that knew. A call nobody answered knows nothing of codes, and
  // must not take the field away with what is typed in it.
  const [answered, setAnswered] = useState<InviteFormState>(null);
  if (state && "factor" in state && state !== answered) setAnswered(state);
  const [putAway, setPutAway] = useState<InviteFormState>(null);
  const asked = answered?.asked === true && answered !== putAway;
  const needs = asked || roles.some((r) => r.guarded && ticked.has(r.id)) ? (answered ? answered.factor : factor) : null;
  const code = useRefusedCode(state);
  const email = useRef<HTMLInputElement>(null);
  const setUp = useRef<HTMLAnchorElement>(null);

  // Where the focus goes when the way on is not where the press was: to the link
  // that leads there, or, when the answer took the pressed control away (a code
  // that was right has no field any more), to what comes next.
  useEffect(() => {
    if (state && "asked" in state && state.factor === "enrol") setUp.current?.focus();
    else if (state && document.activeElement === document.body) email.current?.focus();
  }, [state]);

  return (
    <ActionForm
      action={action}
      answer={state}
      saved="clear"
      onReset={() => setTicked(new Set())}
      className="flex max-w-lg flex-col gap-4"
    >
      <Field label={t("email")} htmlFor="invite-email" hint={t("emailHint")} required>
        <Input
          id="invite-email"
          ref={email}
          type="email"
          name="email"
          required
          autoComplete="off"
          placeholder={t("emailPlaceholder")}
          disabled={pending}
        />
      </Field>
      <fieldset className="flex flex-col gap-2" disabled={pending}>
        <legend className="mb-1.5 text-sm font-medium">{t("roles")}</legend>
        <div className="flex flex-col divide-y divide-border rounded-md border border-border">
          {roles.map((r) => (
            <Label key={r.id} className="items-start gap-2.5 px-3 py-2 leading-5 font-normal">
              <Checkbox
                name="roleIds"
                value={r.id}
                disabled={pending}
                className="mt-0.5"
                aria-labelledby={`invite-role-${r.id}`}
                aria-describedby={r.what ? `invite-role-${r.id}-what` : undefined}
                onCheckedChange={(on) => {
                  setTicked((was) => new Set(on === true ? [...was, r.id] : [...was].filter((id) => id !== r.id)));
                  if (asked) setPutAway(answered);
                }}
              />
              <span className="min-w-0">
                <span id={`invite-role-${r.id}`}>{r.name}</span>
                {r.what ? (
                  <span id={`invite-role-${r.id}-what`} className="block text-xs text-muted-foreground">
                    {r.what}
                  </span>
                ) : null}
              </span>
            </Label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t("pickRole")}</p>
      </fieldset>
      {needs === "step_up" ? (
        <Field label={t("codeLabel")} htmlFor="invite-code" hint={t("codeHint")} required>
          <FactorCodeInput
            id="invite-code"
            ref={code}
            name="code"
            required
            disabled={pending}
            className="num-id w-40 font-mono"
          />
        </Field>
      ) : null}
      {needs === "enrol" ? (
        <p className="text-sm" data-testid="invite-needs-factor">
          {t("needsFactor")}{" "}
          <Link
            ref={setUp}
            href={enrolHref}
            className="rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {t("setUpFactor")}
          </Link>
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start">
        <SendIcon />
        {pending ? t("submitting") : t("submit")}
      </Button>
      {/* Never beside its own sentence above, nor about a code no longer asked for. */}
      {(needs === "enrol" && asked) || (state !== null && state === putAway) ? null : <FormMessage state={state} />}
    </ActionForm>
  );
}

"use client";

import { useTranslations } from "next-intl";

import { ActionForm } from "@/components/action-form";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormAction } from "@/components/use-reach";
import { useRefusedCode } from "@/components/use-refused-code";

import { verifyStepUpAction } from "./actions";

export function StepUpForm({ next }: { next: string }) {
  const t = useTranslations("account.stepUp");
  const [state, action, pending] = useFormAction(verifyStepUpAction);
  const code = useRefusedCode(state);

  return (
    <ActionForm action={action} answer={state} saved="keep" className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Field label={t("label")} htmlFor="step-up-code" hint={t("codeHint")}>
        <Input
          ref={code}
          id="step-up-code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={32}
          required
          autoFocus
          className="otp-field h-10 text-lg"
        />
      </Field>
      <Button type="submit" size="lg" disabled={pending} className="w-full">
        {pending ? t("verifying") : t("verify")}
      </Button>
      <FormMessage state={state} />
    </ActionForm>
  );
}

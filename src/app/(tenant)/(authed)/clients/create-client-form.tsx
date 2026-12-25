"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { ActionForm } from "@/components/action-form";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormAction } from "@/components/use-reach";

import { createClientAction } from "./actions";

/** Title-only creation (UI.md rule 2): one required field, Enter creates and refocuses. */
export function CreateClientForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const t = useTranslations("clients.create");
  const [state, action, pending] = useFormAction(createClientAction);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state?.ok) {
      toast.success(state.message);
      nameRef.current?.focus();
    }
  }, [state]);

  return (
    <ActionForm action={action} answer={state} saved="clear" className="flex flex-wrap items-end gap-3">
      <Field label={t("name")} htmlFor="client-name" className="min-w-56 flex-1">
        <Input
          id="client-name"
          ref={nameRef}
          name="name"
          required
          maxLength={200}
          autoFocus={autoFocus}
          placeholder={t("namePlaceholder")}
          disabled={pending}
        />
      </Field>
      <Field label={t("orgNr")} htmlFor="client-orgnr" className="w-40">
        <Input
          id="client-orgnr"
          name="orgNr"
          maxLength={32}
          className="num-id font-mono"
          disabled={pending}
        />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? t("submitting") : t("submit")}
      </Button>
      {state && !state.ok ? <FormMessage state={state} className="basis-full" /> : null}
    </ActionForm>
  );
}

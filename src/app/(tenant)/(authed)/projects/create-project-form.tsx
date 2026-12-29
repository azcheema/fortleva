"use client";

import { PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ActionForm } from "@/components/action-form";
import { Field, FormMessage, KeyboardHint } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useFormAction } from "@/components/use-reach";
import { KEY_MAX, keyFromName } from "@/lib/project-key";
import type { FormResult } from "@/lib/server-actions";
import { cn } from "@/lib/utils";

import { TemplatePicker, type TemplateChoiceView } from "./template-picker";

/**
 * A NEW PROJECT (UI.md rule 2): whom it is for and what it is called; that is
 * all that has to be answered. Its short name follows the name as it is typed
 * and stands there to be changed. Nobody having touched it, it is not sent: the
 * server makes the same one and takes the first that is free (ACME, ACME2 …),
 * so a second project for one client is not refused over a word nobody chose.
 *
 * Enter creates it and starts the next: the name has the keyboard again and the
 * client stays chosen, for several of one client in a row. On a client's own
 * page (`forClient`) there is nobody to choose. A workspace with templates offers
 * one, and its Start date once chosen (slice 124, C100: `TemplatePicker`).
 */
export function CreateProjectForm({
  action: create,
  clients,
  forClient,
  templates,
  today,
  autoFocus = false,
}: {
  action: (prev: FormResult | null, formData: FormData) => Promise<FormResult>;
  templates: TemplateChoiceView[];
  today: string;
  autoFocus?: boolean;
} & ({ clients: { id: string; name: string }[]; forClient?: undefined } | { forClient: string; clients?: undefined })) {
  const t = useTranslations("projects.create");
  const [state, action, pending] = useFormAction(create);
  // The name's own field holds it (words typed before the page's script has run
  // stay there); this copy is what the short name is made from.
  const [name, setName] = useState("");
  /** A short name somebody typed; null while it follows the name. */
  const [typed, setTyped] = useState<string | null>(null);
  const clientRef = useRef<HTMLSelectElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // Read at the press: by the time the answer is here the form has cleared
  // itself, the select has fallen back to the first client, and the next
  // project of the batch would have been created for THEM.
  const chosen = useRef("");
  useEffect(() => {
    if (!state?.ok) return;
    toast.success(state.message);
    if (clientRef.current && chosen.current) clientRef.current.value = chosen.current;
    nameRef.current?.focus();
  }, [state]);

  const key = typed ?? keyFromName(name);
  return (
    <ActionForm
      action={action}
      answer={state}
      saved="clear"
      onSubmit={() => {
        chosen.current = clientRef.current?.value ?? "";
      }}
      onReset={() => {
        setName("");
        setTyped(null);
      }}
      className="flex flex-col gap-4"
    >
      <div className={cn("grid grid-cols-1 items-start gap-3", clients ? "sm:grid-cols-[14rem_1fr_9rem]" : "sm:grid-cols-[1fr_9rem]")}>
        {clients ? (
          <Field label={t("client")} htmlFor="p-client">
            <NativeSelect ref={clientRef} id="p-client" name="clientId" required defaultValue={clients[0]?.id} disabled={pending}>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : (
          <input type="hidden" name="clientId" value={forClient} />
        )}
        <Field label={t("name")} htmlFor="p-name">
          <Input
            id="p-name"
            ref={nameRef}
            name="name"
            required
            maxLength={200}
            placeholder={t("namePlaceholder")}
            onChange={(e) => setName(e.target.value)}
            autoFocus={autoFocus}
            disabled={pending}
          />
        </Field>
        <Field label={t("key")} htmlFor="p-key">
          <Input
            id="p-key"
            // Without a name a field is not sent.
            name={typed ? "key" : undefined}
            value={key}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => {
              if (typed?.trim() === "") setTyped(null);
            }}
            maxLength={KEY_MAX}
            pattern="[A-Za-z][A-Za-z0-9]{0,7}"
            title={t("keyRule")}
            placeholder={t("keyPlaceholder")}
            aria-describedby="p-key-says"
            className="num-id font-mono uppercase"
            disabled={pending}
          />
        </Field>
        <p id="p-key-says" className="text-xs text-muted-foreground sm:col-span-full">
          {t("keyHint", { key: key.trim() === "" ? t("keyPlaceholder") : key.trim().toUpperCase() })}
        </p>
      </div>
      {templates.length > 0 ? (
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[14rem_12rem]">
          <TemplatePicker templates={templates} today={today} disabled={pending} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" disabled={pending}>
          <PlusIcon />
          {pending ? t("submitting") : t("submit")}
        </Button>
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <KeyboardHint keys={["Enter"]} />
          {t("enterHint")}
        </span>
      </div>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

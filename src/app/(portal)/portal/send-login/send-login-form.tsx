"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

// A LEAF, never the vault barrel (which reaches Prisma): what each secret
// field is called and which ones are text. The portal list and the share
// page import it too.
import { fieldLabelKey, isMultilineSecret, type FieldsByType } from "@/app/(tenant)/(authed)/vault/vault-shape";
import { ActionForm } from "@/components/action-form";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useFormAction } from "@/components/use-reach";
import type { CredentialType } from "@/modules/vault";
import type { PortalProjectOption } from "@/projects/portal";

import { sendLoginAction } from "./actions";

/**
 * THE "SEND US A LOGIN" FORM (Phase 3V slice 96; founder decision C64).
 *
 * A REFUSAL, OR A SEND NOBODY ANSWERED, LEAVES EVERYTHING AS TYPED, the
 * two selects included (the code review's medium): fallen back to their
 * first option they would post what nobody picked — a login filed on the
 * company instead of the project, or a key refused as "not a Login field".
 * On success the action redirects and this component is gone, so nothing
 * typed — the secret included — outlives the send.
 *
 * A PRESS BEFORE THE PAGE'S SCRIPT HAS LOADED — a slow phone, a failed
 * chunk, a proxy that strips scripts — still hands the login over, and never
 * as a GET with the secret in the address bar, the history and an access log
 * (the fix-pass review's medium): `useFormAction` puts a real POST in the
 * server's HTML, and `portal-send-login.spec.ts` sends one with JavaScript
 * off and checks.
 *
 * THE SECRET INPUTS ARE MASKED TEXT (`secret-mask`), never
 * `type="password"`, as on the agency's side (`add-credential.tsx`): a
 * password field makes the browser offer to save this login as the
 * client's PORTAL password, or to fill the portal password in. Notes and
 * private keys are text, typed in a textarea.
 *
 * THE PROJECT is the one place the form names anything: "for the company"
 * (the default) or one of the client's portal projects. Only the secret
 * fields of the chosen type are posted.
 */
export function SendLoginForm({
  types,
  fieldsByType,
  projects,
  ask,
}: {
  types: readonly CredentialType[];
  fieldsByType: FieldsByType;
  projects: readonly PortalProjectOption[];
  /**
   * The agency's ask this form answers (slice 98, C66), or null for a
   * hand-over the client starts. With one, the kind and the name start as
   * the agency wrote them (both still the client's to change), the ask's
   * id rides along, and there is no project picker: the login lands where
   * the ASK says, which the page states above the form.
   */
  ask: { readonly id: string; readonly type: CredentialType; readonly name: string } | null;
}) {
  const t = useTranslations("portal.sendLogin.form");
  const tVault = useTranslations("vault");
  const [state, action, pending] = useFormAction(sendLoginAction);
  const [type, setType] = useState<CredentialType>(ask?.type ?? "LOGIN");
  const [name, setName] = useState(ask?.name ?? "");
  const [projectId, setProjectId] = useState("");
  const [username, setUsername] = useState("");
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [secrets, setSecrets] = useState<Readonly<Record<string, string>>>({});
  const setSecret = (key: string, value: string) => setSecrets((prev) => ({ ...prev, [key]: value }));

  return (
    <ActionForm
      action={action}
      answer={state}
      saved="keep"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      data-testid="send-login-form"
    >
      <Field label={t("type")} htmlFor="sl-type">
        <NativeSelect
          id="sl-type"
          name="type"
          value={type}
          onChange={(e) => setType(e.target.value as CredentialType)}
          disabled={pending}
        >
          {types.map((k) => (
            <option key={k} value={k}>
              {tVault(`types.${k}`)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {ask ? <input type="hidden" name="askId" value={ask.id} /> : null}
      {!ask && projects.length > 0 ? (
        <Field label={t("project")} htmlFor="sl-project">
          <NativeSelect
            id="sl-project"
            name="projectId"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            disabled={pending}
          >
            <option value="">{t("noProject")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      <Field label={t("name")} htmlFor="sl-name" hint={t("nameHint")} required className="sm:col-span-2">
        <Input
          id="sl-name"
          name="name"
          required
          maxLength={200}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={pending}
        />
      </Field>
      <Field label={tVault("row.username")} htmlFor="sl-username">
        <Input
          id="sl-username"
          name="username"
          maxLength={320}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          disabled={pending}
        />
      </Field>
      <Field label={tVault("row.url")} htmlFor="sl-url">
        <Input
          id="sl-url"
          name="url"
          inputMode="url"
          maxLength={2048}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={pending}
        />
      </Field>
      {fieldsByType[type].map((key) => (
        <Field
          key={`${type}-${key}`}
          label={tVault(fieldLabelKey(key))}
          htmlFor={`sl-secret-${key}`}
          className={isMultilineSecret(key) ? "sm:col-span-2" : undefined}
        >
          {isMultilineSecret(key) ? (
            <Textarea
              id={`sl-secret-${key}`}
              name={`secret.${key}`}
              rows={4}
              className="font-mono text-xs"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={secrets[key] ?? ""}
              onChange={(e) => setSecret(key, e.target.value)}
              disabled={pending}
            />
          ) : (
            <Input
              id={`sl-secret-${key}`}
              name={`secret.${key}`}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="secret-mask font-mono"
              data-lpignore="true"
              data-1p-ignore=""
              value={secrets[key] ?? ""}
              onChange={(e) => setSecret(key, e.target.value)}
              disabled={pending}
            />
          )}
        </Field>
      ))}
      <Field label={t("notes")} htmlFor="sl-notes" hint={t("notesHint")} className="sm:col-span-2">
        <Textarea
          id="sl-notes"
          name="notes"
          rows={2}
          maxLength={5000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          disabled={pending}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? t("sending") : t("submit")}
        </Button>
        {state && !state.ok ? <FormMessage state={state} /> : null}
      </div>
    </ActionForm>
  );
}

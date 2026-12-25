"use client";

import { MODULES } from "@/authz/catalog";

import { CheckIcon, MinusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { ActionForm } from "@/components/action-form";
import { InlineConfirm } from "@/components/inline-confirm";
import { useKeepUnsaved, useKeptText } from "@/components/kept-text";
import { Callout, Field, FormMessage } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormAction } from "@/components/use-reach";
import { useRun } from "@/components/use-run";
import { useTicks } from "@/components/use-ticks";
import { cn } from "@/lib/utils";

import { changeRolePermissionsAction, createRoleAction, deleteRoleAction } from "./actions";

export type PermissionGroup = {
  module: string;
  permissions: { code: string; description: string; requiresMfa: boolean }[];
};

/** Every catalog module has a heading key in both locales (roles.modules.*); derived, never re-listed. */
type ModuleKey = (typeof MODULES)[number];
const isModuleKey = (m: string): m is ModuleKey => (MODULES as readonly string[]).includes(m);

/** `client:view` reads faster as a quiet namespace plus a loud verb. */
function PermissionCode({ code, granted }: { code: string; granted: boolean }) {
  const [resource, verb] = code.split(":");
  return (
    <code className={cn("font-mono text-xs", granted ? "text-foreground" : "text-muted-foreground")}>
      <span className="text-muted-foreground">
        {resource}
        {":"}
      </span>
      {verb}
    </code>
  );
}

/** A role's card is closed when the page is drawn, and changes nobody sees are as good as lost. */
const openItsCard = (el: HTMLElement | null) => {
  const card = el?.closest("details");
  if (card) card.open = true;
};

/**
 * One role's permission matrix.
 *
 * Sixty-three codes is too many to read as a wall, so the matrix is a
 * single scrolling column with a STICKY module header: whatever row
 * the eye is on, the module it belongs to is still on screen. The
 * scroll container is what makes the stickiness real — an
 * overflow-hidden card would make position:sticky inert.
 *
 * System roles render as a read-only ledger (tick / dash) rather than
 * 63 disabled checkboxes: they cannot be edited, so a checkbox would
 * be a control that lies. Custom roles get real checkboxes when the
 * viewer holds role:edit.
 *
 * WHAT WAS CHANGED AND NOT SAVED IS KEPT: a save with an old code goes to the
 * page that asks for a fresh one, and the ticks were gone on the way back with
 * nothing to say so — an owner could believe a permission was taken away.
 */
export function RolePermissionsForm({
  role,
  groups,
  canEdit,
}: {
  role: {
    id: string;
    isSystem: boolean;
    codes: string[];
    revokedCodes: string[];
  };
  groups: PermissionGroup[];
  canEdit: boolean;
}) {
  const t = useTranslations("roles");
  const [state, action, pending] = useFormAction(changeRolePermissionsAction);
  const held = new Set(role.codes);
  const revoked = new Set(role.revokedCodes);
  const editable = canEdit && !role.isSystem;
  const kept = useKeptText<readonly (readonly [code: string, on: boolean])[]>(`role/${role.id}`, null, (changed) =>
    changed.every(([code, on]) => held.has(code) === on),
  );
  const ticks = useTicks(held, state, new Map(kept.words ?? []));
  const changes = [...ticks.mine];
  useKeepUnsaved(kept, changes.length > 0 ? changes : null, null);

  return (
    <ActionForm action={action} answer={state} saved="keep" className="mt-3 flex flex-col gap-3">
      <input type="hidden" name="roleId" value={role.id} />
      {changes.map(([code, on]) => (
        <input key={code} type="hidden" name={on ? "grant" : "revoke"} value={code} />
      ))}
      {editable && kept.words !== null ? (
        <div ref={openItsCard} data-testid="role-unsaved">
          <Callout tone="caution" title={t("unsaved.title")}>
            <div className="flex flex-col items-start gap-3">
              <p>{t("unsaved.body")}</p>
              <Button type="button" variant="outline" size="sm" disabled={pending} onClick={ticks.forget}>
                {t("unsaved.drop")}
              </Button>
            </div>
          </Callout>
        </div>
      ) : null}
      {role.isSystem ? <Callout tone="info">{t("systemReadOnly")}</Callout> : null}
      {revoked.size > 0 ? (
        <Callout tone="caution" title={t("tombstoneTitle")}>
          {t("tombstoneBody", { count: revoked.size })}
        </Callout>
      ) : null}

      <fieldset
        disabled={!editable || pending}
        className="max-h-96 overflow-y-auto rounded-md border border-border"
      >
        {groups.map((g) => (
          <div key={g.module}>
            <h4 className="hairline-b sticky top-0 z-1 bg-card px-3 py-1.5 eyebrow text-muted-foreground">
              {isModuleKey(g.module) ? t(`modules.${g.module}`) : g.module}
            </h4>
            <ul className="flex flex-col">
              {g.permissions.map((p) => {
                const granted = held.has(p.code);
                const rowClass = "flex min-h-8 items-center gap-2.5 px-3 py-1 font-normal";
                const body = (
                  <>
                    <PermissionCode code={p.code} granted={granted} />
                    {p.requiresMfa ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            role="img"
                            aria-label={t("requiresMfa")}
                            className="cursor-help text-muted-foreground"
                          >
                            {"✦"}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{t("requiresMfa")}</TooltipContent>
                      </Tooltip>
                    ) : null}
                    {revoked.has(p.code) ? (
                      <Badge variant="caution" className="ml-auto">
                        {t("tombstone")}
                      </Badge>
                    ) : null}
                  </>
                );
                return (
                  <li key={p.code} className="scroll-mt-8 border-b border-border last:border-0">
                    {editable ? (
                      <Label className={rowClass} title={p.description}>
                        <Checkbox
                          checked={ticks.isOn(p.code)}
                          onCheckedChange={(on) => ticks.set(p.code, on === true)}
                          disabled={pending}
                        />
                        {body}
                      </Label>
                    ) : (
                      // No control to label: a system role is a ledger, so the
                      // grant state is an icon plus a word for screen readers.
                      <div className={rowClass} title={p.description}>
                        <span
                          className={cn(
                            "inline-flex size-4 shrink-0 items-center justify-center",
                            granted ? "text-(--tone-success-line)" : "text-muted-foreground",
                          )}
                        >
                          {granted ? (
                            <CheckIcon aria-hidden="true" className="size-3.5" />
                          ) : (
                            <MinusIcon aria-hidden="true" className="size-3.5" />
                          )}
                          <span className="sr-only">{granted ? t("granted") : t("notGranted")}</span>
                        </span>
                        {body}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </fieldset>

      {editable ? (
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? t("saving") : t("save")}
          </Button>
          <FormMessage state={state} className="text-xs" />
        </div>
      ) : null}
    </ActionForm>
  );
}

/**
 * Deleting a role is destructive, so it asks (UI.md §5.9) — and it asks
 * at resting weight `outline`. The solid `--destructive` fill is spent
 * on the "Yes" of the question and nowhere else, so a page of role
 * cards is not a page of red buttons.
 */
export function DeleteRoleForm({ roleId, name }: { roleId: string; name: string }) {
  const t = useTranslations("roles");
  const tCommon = useTranslations("common");
  const { pending, run } = useRun();
  return (
    <InlineConfirm
      label={tCommon("delete")}
      question={t("deleteConfirm", { name })}
      variant="outline"
      tone="danger"
      size="sm"
      pending={pending}
      onConfirm={() =>
        void run(() => {
          const fd = new FormData();
          fd.set("roleId", roleId);
          return deleteRoleAction(null, fd);
        })
      }
    />
  );
}

export function CreateRoleForm({
  templates,
}: {
  templates: { templateKey: string; displayName: string }[];
}) {
  const t = useTranslations("roles.create");
  const [state, action, pending] = useFormAction(createRoleAction);
  const [templateKey, setTemplateKey] = useState("blank");
  return (
    <ActionForm
      action={action}
      answer={state}
      saved="clear"
      onReset={() => setTemplateKey("blank")}
      className="flex max-w-lg flex-col gap-4"
    >
      <Field label={t("name")} htmlFor="role-name" required>
        <Input id="role-name" type="text" name="name" required minLength={2} maxLength={60} disabled={pending} />
      </Field>
      <Field label={t("description")} htmlFor="role-description">
        <Input id="role-description" type="text" name="description" maxLength={200} disabled={pending} />
      </Field>
      <Field label={t("startFrom")} htmlFor="role-template" hint={t("startFromHint")}>
        {/* Radix Select cannot carry an empty-string item value; "blank" maps to "" for the action. */}
        <input type="hidden" name="templateKey" value={templateKey === "blank" ? "" : templateKey} />
        <Select value={templateKey} onValueChange={setTemplateKey} disabled={pending}>
          <SelectTrigger id="role-template" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="blank">{t("blank")}</SelectItem>
            {templates.map((tpl) => (
              <SelectItem key={tpl.templateKey} value={tpl.templateKey}>
                {t("clone", { name: tpl.displayName })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? t("submitting") : t("submit")}
      </Button>
      <FormMessage state={state} />
    </ActionForm>
  );
}

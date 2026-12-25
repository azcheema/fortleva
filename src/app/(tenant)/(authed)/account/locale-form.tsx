"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Field } from "@/components/semantic";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useRun } from "@/components/use-run";
import { LOCALES } from "@/i18n/config";

import { setLocaleAction } from "./actions";

const WORKSPACE_DEFAULT = "__default";

/**
 * Language switcher (UI.md §5.10: settings forms auto-save per field —
 * no Save button). Writes User.locale via a server action, then
 * refreshes so every server component re-renders in the new locale.
 */
export function LocaleForm({ current }: { current: string }) {
  const t = useTranslations("account.language");
  const tCommon = useTranslations("common");
  const { pending, run } = useRun();
  const [value, setValue] = useState(current || WORKSPACE_DEFAULT);
  // The page read again: a change whose answer was lost went through after all.
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setValue(current || WORKSPACE_DEFAULT);
  }

  const onChange = (next: string) => {
    setValue(next);
    const fd = new FormData();
    fd.set("locale", next === WORKSPACE_DEFAULT ? "" : next);
    void run(() => setLocaleAction(null, fd)).then((saved) => {
      // Refused or unanswered: back to the last one the server confirmed, beside the reason.
      if (!saved) setValue(value);
    });
  };

  return (
    <Field label={t("label")} htmlFor="locale">
      <Select value={value} onValueChange={onChange} disabled={pending}>
        <SelectTrigger id="locale" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={WORKSPACE_DEFAULT}>{t("workspaceDefault")}</SelectItem>
          {LOCALES.map((l) => (
            <SelectItem key={l} value={l}>
              {tCommon(`languageName.${l}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

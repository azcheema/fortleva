"use client";

import { useTranslations } from "next-intl";

import { Field, InlineEdit } from "@/components/semantic";
import { useRun } from "@/components/use-run";

import { setNameAction } from "./actions";

/**
 * Display name on the global identity (User.name) — what every other
 * member sees in the member list, on assignments and in avatars.
 *
 * Inline edit rather than an input with a Save button (UI.md §5.10): a
 * name is read far more often than it is changed, so at rest it is the
 * value, and the control appears on click / Enter / F2.
 *
 * A saved name stays on screen until the page's own fresh render brings it:
 * that comes from Better Auth's session, which a refresh does not always
 * re-read in the same tick, and a name snapping back for a moment is
 * indistinguishable from a failed save. (`InlineEdit` follows the server only
 * when its value actually changes.) A refused one is marked "Not saved".
 *
 * Until this field existed the only way to change a name was an UPDATE
 * against the database, which bypasses validation, the audit trail and
 * Better Auth's session cache.
 */
export function NameForm({ current }: { current: string }) {
  const t = useTranslations("account.name");
  const { run } = useRun();

  return (
    <Field label={t("label")} htmlFor="displayName" hint={t("hint")}>
      <InlineEdit
        kind="text"
        name="name"
        value={current}
        label={t("label")}
        placeholder={t("placeholder")}
        inputProps={{ id: "displayName", required: true, maxLength: 80, autoComplete: "name" }}
        className="-ml-2.5"
        onCommit={(next) => {
          const fd = new FormData();
          fd.set("name", next);
          return run(() => setNameAction(null, fd));
        }}
      />
    </Field>
  );
}

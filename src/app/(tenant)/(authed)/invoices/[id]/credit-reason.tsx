"use client";

import { useTranslations } from "next-intl";

import { InlineEdit } from "@/components/semantic";
import { useRun } from "@/components/use-run";

import { updateDraftDetailsAction } from "../actions";

/**
 * A credit-note draft's REASON (slice 108b; C77 (b)) — read-first, saved on
 * its own commit like every draft detail (`draft-details.tsx`). It is
 * required, so clearing it is refused and the field goes back to what is
 * saved.
 */
export function CreditReason({ invoiceId, value, editable }: { invoiceId: string; value: string; editable: boolean }) {
  const t = useTranslations("invoices.credit");
  const { run } = useRun();
  return (
    <InlineEdit
      kind="multiline"
      name="creditReason"
      value={value}
      label={t("reasonLabel")}
      placeholder={t("reasonPlaceholder")}
      readOnly={!editable}
      className={editable ? "min-w-0" : "px-2.5"}
      onCommit={(next) => run(() => updateDraftDetailsAction(invoiceId, { creditReason: next }))}
    />
  );
}

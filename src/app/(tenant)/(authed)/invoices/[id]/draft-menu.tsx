"use client";

import { Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import { RowActions } from "@/components/semantic";
import { useReach } from "@/components/use-reach";

import { deleteDraftAction } from "../actions";

/**
 * The draft's own verbs (MANDATE 2): Delete draft — danger, asks first;
 * `invoice:delete` (owners and admins). An issued invoice has no delete: it
 * is credited (slice 108b; a credit-note draft takes `invoice:credit` too). The toast comes from here, before the list loads,
 * because the page that held the menu is gone once it succeeds.
 *
 * A corrected copy's draft (slice 140, C116) is the only invoice its original's
 * payment can ever be counted for: the credited invoice makes no second copy.
 * So the question says what goes with it.
 */
export function DraftMenu({
  invoiceId,
  label,
  creditNote,
  paymentOf,
}: {
  invoiceId: string;
  label: string;
  creditNote: boolean;
  /** The number of the invoice whose payment this draft could be paid with, or null. */
  paymentOf: string | null;
}) {
  const t = useTranslations("invoices.draft");
  const router = useRouter();
  const reach = useReach();
  const [, start] = useTransition();
  return (
    <RowActions
      label={label}
      items={[
        {
          key: "delete",
          label: creditNote ? t("creditDelete") : t("delete"),
          icon: Trash2Icon,
          tone: "danger",
          confirm: creditNote
            ? t("creditDeleteConfirm")
            : paymentOf !== null
              ? t("deleteConfirmPaid", { number: paymentOf })
              : t("deleteConfirm"),
          onSelect: () =>
            start(async () => {
              const r = await reach(() => deleteDraftAction(invoiceId));
              if (!r.ok) {
                toast.error(r.message);
                return;
              }
              toast.success(r.message);
              router.push("/invoices");
            }),
        },
      ]}
    />
  );
}

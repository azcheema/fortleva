"use client";

import { PencilIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { RowActions } from "@/components/semantic";
import { useRun } from "@/components/use-run";

import { deleteContractTemplateAction } from "./actions";

/** A template row's verbs: Edit, and Delete — danger, asks first. */
export function TemplateMenu({ templateId, name }: { templateId: string; name: string }) {
  const t = useTranslations("contracts.templates");
  const router = useRouter();
  const { run } = useRun();
  return (
    <RowActions
      label={t("menu", { name })}
      items={[
        {
          key: "edit",
          label: t("edit"),
          icon: PencilIcon,
          onSelect: () => router.push(`/settings/contracts/${templateId}`),
        },
        {
          key: "delete",
          label: t("delete"),
          icon: Trash2Icon,
          tone: "danger",
          confirm: t("deleteConfirm"),
          onSelect: () => void run(() => deleteContractTemplateAction(templateId)),
        },
      ]}
    />
  );
}

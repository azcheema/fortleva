"use client";

import { useTranslations } from "next-intl";
import { toast } from "sonner";

/**
 * SAYS THAT THE PAGE IS OLDER THAN THE APP, where it would otherwise have read
 * itself again: after a deploy Next answers that by loading the whole page, and
 * nobody pressed for it (`src/lib/ask-server.ts`). One toast, however many
 * surfaces find out.
 */
export function useTellUpdated(): () => void {
  const t = useTranslations("common.failure");
  return () => {
    toast.warning(t("updated"), { id: "page-updated", duration: 30_000 });
  };
}

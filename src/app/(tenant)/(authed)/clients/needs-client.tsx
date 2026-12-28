import { ArchiveRestoreIcon, Building2Icon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { clientNeeded, type ClientCtx } from "@/clients/service";
import { EmptyState } from "@/components/semantic";
import { Button } from "@/components/ui/button";

/**
 * "Add a client first" (slice 150): what a page says when the thing it makes
 * needs a client and the member has no active one to choose. A project, an
 * invoice and a contract all wait for one; each said so in its own words
 * before, and two of the three led nowhere.
 *
 * WHAT IT LEADS TO IS WHAT HELPS THE READER: adding one, restoring an
 * archived one, or asking a colleague (`clientNeeded` says which, and why).
 */
export async function NeedsClient({
  ctx,
  why,
}: {
  ctx: ClientCtx;
  /** What is waiting: it picks the sentence. */
  why: "project" | "invoice" | "contract";
}) {
  const t = await getTranslations("clients.needed");
  const { step, restorable } = await clientNeeded(ctx);
  if (step === "ask") return <EmptyState variant="forbidden" icon={Building2Icon} title={t("askTitle")} body={t("askBody")} />;

  const archived = (
    <Button asChild size="sm" variant="outline">
      <Link href="/clients?archived=1">
        <ArchiveRestoreIcon aria-hidden="true" />
        {t("archivedAction")}
      </Link>
    </Button>
  );
  if (step === "restore") {
    return <EmptyState variant="empty" icon={Building2Icon} title={t("archivedTitle")} body={t("archivedBody")} action={archived} />;
  }
  return (
    <EmptyState
      variant="empty"
      icon={Building2Icon}
      title={t("title")}
      body={t(why)}
      action={
        <Button asChild size="sm">
          <Link href="/clients#new-client">
            <PlusIcon aria-hidden="true" />
            {t("action")}
          </Link>
        </Button>
      }
      secondary={restorable ? archived : undefined}
    />
  );
}

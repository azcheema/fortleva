"use client";

import { useTranslations } from "next-intl";

import { Pending } from "@/components/semantic/field";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";

import { unscheduleUpdateAction } from "./actions";

/**
 * A SCHEDULED UPDATE'S ONE VERB (slice 135, founder decision C112 (a)): it is
 * locked until it goes out, so the way back to editing — or discarding — is
 * Unschedule, which makes it a plain draft again. Offered to a member who may
 * publish; the server asks the publish code either way. No confirm: nothing
 * is lost (the draft and its text stay), and scheduling again is two clicks.
 */
export function ScheduledActions({ projectKey, id }: { projectKey: string; id: string }) {
  const t = useTranslations("projects.updates.scheduled");
  const tCommon = useTranslations("common");
  const { pending, run } = useRun();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending}
      data-testid="update-unschedule"
      onClick={() =>
        // Refused, it may have gone out a moment ago: `run` refreshes then too,
        // so the page shows what it is now (the published post, with Retract
        // while its window is open).
        void run(async () => {
          const r = await unscheduleUpdateAction({ projectKey, id });
          return r.ok ? { ok: true, message: t("unscheduled") } : { ok: false, message: r.message || t("failed") };
        })
      }
    >
      {pending ? <Pending label={tCommon("loading")} /> : t("unschedule")}
    </Button>
  );
}

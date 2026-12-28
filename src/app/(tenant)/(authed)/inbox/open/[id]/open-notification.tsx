"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { useReach } from "@/components/use-reach";

import { openNotificationAction } from "./actions";

/**
 * Opens the notification that was tapped, or whose mail was (slice 106): once per mount — a re-render must
 * not open it twice — then goes where its inbox row would. After a workspace
 * switch it is a FULL navigation, as the picker's switch is: every segment the
 * router holds belongs to the other workspace.
 *
 * AN OPEN NOBODY ANSWERED SAYS SO HERE, never on a page stuck at "Opening…",
 * and offers the two ways on: again, or the inbox. It does not go to the inbox
 * by itself: a phone is where the connection drops, and Next answers a
 * navigation it cannot fetch with the browser's own error page
 * (`use-reach.ts`).
 */
export function OpenNotification({ id, elsewhere }: { id: string; elsewhere: string | null }) {
  const t = useTranslations("inbox.open");
  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const reach = useReach();
  const started = useRef(false);
  const [opening, startOpening] = useTransition();
  const [failed, setFailed] = useState<string | null>(null);

  const open = useCallback(
    () =>
      startOpening(async () => {
        const r = await reach(() => openNotificationAction(id, elsewhere));
        if ("unreached" in r) setFailed(r.message);
        else if (r.switched) window.location.assign(r.href);
        else router.replace(r.href);
      }),
    [id, elsewhere, reach, router],
  );
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    open();
  }, [open]);

  return (
    <div className="flex flex-col items-start gap-3 p-6">
      <p className="text-sm text-muted-foreground" role="status">
        {failed !== null && !opening ? failed : t("opening")}
      </p>
      {failed !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (!opening) open();
            }}
          >
            {tCommon("retry")}
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/inbox">{tNav("inbox")}</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

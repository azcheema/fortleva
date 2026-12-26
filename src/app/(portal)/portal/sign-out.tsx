"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { contactAuthClient } from "@/auth/client";
import { FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useReach } from "@/components/use-reach";

/**
 * THE CLIENT'S WAY OUT, in the bar of every portal page. A sign-in lasts for as
 * long as its person comes by (`src/auth/lasting-cookie.ts`), so on a computer
 * that is not theirs they have to be able to end it themselves.
 *
 * It leaves by a FULL PAGE LOAD: this tab's memory holds what they had
 * half-written (`src/lib/kept-text.ts`) and the pages they have been on, and
 * neither is for whoever sits down next. A refusal stands in the bar instead,
 * and the page stays: nobody walks away believing they are signed out.
 *
 * Under View-as it is drawn like everything else the client gets, and is
 * `inert` like everything else there.
 */
export function PortalSignOut() {
  const t = useTranslations("common");
  const reach = useReach();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    const r = await reach(() => contactAuthClient.signOut());
    const failed = "unreached" in r ? r.message : r.error ? t("failure.server") : null;
    if (failed === null) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load is the point, above
      window.location.assign("/portal/login");
      return;
    }
    setBusy(false);
    setRefusal(failed);
  };

  return (
    <>
      {/* Not `disabled` meanwhile, which takes the focus from it for good. */}
      <Button variant="ghost" size="sm" className="-mr-2.5" aria-disabled={busy || undefined} onClick={signOut}>
        {t("signOut")}
      </Button>
      {refusal === null ? null : (
        <FormMessage state={{ ok: false, message: refusal }} className="basis-full justify-end" />
      )}
    </>
  );
}

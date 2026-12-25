"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { FormMessage } from "@/components/form-message";
import { useReach } from "@/components/use-reach";
import type { DownloadAnswer } from "@/lib/download";
import { cn } from "@/lib/utils";

/**
 * A DOWNLOAD: hidden fields and one button. A form post and never a link — the
 * action mints a short-lived address and records the download on the way, and
 * Next loads links ahead of a click.
 *
 * The action answers with the file's address (`toDownload` says why it does
 * not redirect there) and the page stays as it is, whatever is typed on it
 * included — also when there is no file, or nobody answers: that is said in a
 * toast on the members' side; `"here"`, under the button, in the portal, which
 * uses none.
 */
export function DownloadForm({
  action,
  says,
  className,
  children,
}: {
  action: (formData: FormData) => Promise<DownloadAnswer>;
  says: "toast" | "here";
  className?: string;
  /** The hidden fields and the submit button. */
  children: React.ReactNode;
}) {
  const reach = useReach();
  const [pending, start] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);

  return (
    <form
      // What a press made before the page's script ran is posted to.
      // eslint-disable-next-line no-restricted-syntax -- nothing typed to lose, and `onSubmit` prevents it
      action={action as unknown as (formData: FormData) => Promise<void>}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const formData = new FormData(e.currentTarget);
        setRefusal(null);
        start(async () => {
          const r = await reach(() => action(formData));
          if ("url" in r) window.location.assign(r.url);
          else if (says === "toast") toast.error(r.message);
          else setRefusal(r.message);
        });
      }}
      aria-busy={pending}
      className={cn("flex min-w-0 flex-col items-start gap-1", className)}
    >
      {children}
      {refusal ? <FormMessage state={{ ok: false, message: refusal }} /> : null}
    </form>
  );
}

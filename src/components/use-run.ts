"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { useReach } from "@/components/use-reach";
import type { FormResult } from "@/lib/server-actions";

/**
 * Run a server action and TOAST its typed result.
 *
 * The standing trap it exists for (AGENTS.md): an action failure must
 * never look like a revert. Every control that uses this stays bound to
 * the SERVER value — nothing here is optimistic — so a refused write
 * leaves the switch where the database left it and says why, instead of
 * flicking back and looking like a bug.
 *
 * **IT HAS MOVED TWICE FOR THE SAME REASON, so it lives here now.** It
 * was module-private to `projects/[key]/overview-forms.tsx`, came out to
 * `projects/[key]/use-run.ts` when the Portal tab wanted it, and moved
 * to `src/components` when the client Contacts tab became the third
 * feature to need it. A review of that third copy is what prompted the
 * move: there were by then FOUR hand-rolled versions of these nine lines
 * (`clients/[id]/overview-forms.tsx`, `clients/[id]/contacts/
 * contact-forms.tsx`, `members/member-admin.tsx`'s `useAdmin`, and a
 * fifth with a fallback message in `backlog/backlog-table.tsx`), and a
 * rule that lives in four copies is a rule that will hold in three.
 *
 * A CALL NOBODY ANSWERED IS A REFUSAL TOO (`useReach`): it is toasted and the
 * page stays as it was — not refreshed here, which could take the page with it
 * (`<ReadAgain>` does it when that is safe).
 *
 * `run` answers whether it went through, which is what a standalone
 * `<InlineEdit onCommit>` needs to mark refused words "Not saved":
 * `onCommit={(next) => run(() => saveAction(next))}`.
 */
export const useRun = () => {
  const router = useRouter();
  const reach = useReach();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<FormResult>, onOk?: (r: FormResult) => void): Promise<boolean> =>
    new Promise((answered) =>
      start(async () => {
        const r = await reach(fn);
        if (r.ok) {
          // A caution (slice 103) worked but warns — never a green tick.
          if (r.caution) toast.warning(r.message);
          else toast.success(r.message);
          onOk?.(r);
        } else toast.error(r.message);
        answered(r.ok);
        if (!("unreached" in r)) router.refresh();
      }),
    );
  return { pending, run };
};

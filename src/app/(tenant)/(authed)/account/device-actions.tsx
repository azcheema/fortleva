"use client";

import { useTranslations } from "next-intl";

import { InlineConfirm } from "@/components/semantic";
import { useRun } from "@/components/use-run";

import { signOutDeviceAction, signOutOtherDevicesAction } from "./devices-actions";

/**
 * The two verbs of "Your devices" (slice 84). Both ask first, in place
 * (`InlineConfirm`) — a session signed out is a person made to sign in
 * again — and `tone: "danger"` gives the "Yes" its destructive weight. A
 * refusal is toasted, never a silent revert.
 */
export function SignOutDevice({ sessionId, label }: { sessionId: string; label: string }) {
  const t = useTranslations("account.devices");
  const { pending, run } = useRun();
  return (
    <InlineConfirm
      label={t("signOut")}
      question={t("signOutQuestion", { device: label })}
      pending={pending}
      variant="ghost"
      tone="danger"
      onConfirm={() =>
        void run(async () => {
          const r = await signOutDeviceAction(sessionId);
          return r.ok ? { ok: true, message: t("signedOut", { device: label }) } : r;
        })
      }
    />
  );
}

export function SignOutOthers() {
  const t = useTranslations("account.devices");
  const { pending, run } = useRun();
  return (
    <InlineConfirm
      label={t("signOutOthers")}
      question={t("signOutOthersQuestion")}
      pending={pending}
      variant="outline"
      tone="danger"
      onConfirm={() =>
        void run(async () => {
          const r = await signOutOtherDevicesAction();
          return r.ok ? { ok: true, message: t("signedOutOthers", { count: r.value }) } : r;
        })
      }
    />
  );
}

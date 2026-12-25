"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { authClient } from "@/auth/client";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useReach } from "@/components/use-reach";

export function ChangePasswordForm() {
  const t = useTranslations("account.password");
  const router = useRouter();
  const reach = useReach();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const answer = await reach(() =>
      authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true }),
    );
    setBusy(false);
    if ("unreached" in answer) {
      setMessage(answer);
      return;
    }
    if (answer.error) {
      setMessage({ ok: false, message: answer.error.message ?? t("failed") });
      return;
    }
    setCurrent("");
    setNext("");
    setMessage({ ok: true, message: t("changed") });
    // Signing out the other devices gave THIS one a new session: the layout
    // re-reads it, so this browser's phone notifications follow it (Phase 5
    // slice 106, `PwaRegister` — the fix-pass review's nit).
    router.refresh();
  }

  // The change revokes every other session (below), which is a
  // consequence worth stating next to the field rather than in a toast
  // after the fact.
  return (
    <form onSubmit={submit} className="flex max-w-sm flex-col gap-4">
      <Field label={t("current")} htmlFor="current-password">
        <Input
          id="current-password"
          type="password"
          required
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>
      <Field label={t("new")} htmlFor="new-password" hint={t("revokeHint")}>
        <Input
          id="new-password"
          type="password"
          required
          minLength={12}
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>
      <Button type="submit" disabled={busy} className="self-start">
        {busy ? t("submitting") : t("submit")}
      </Button>
      <FormMessage state={message} />
    </form>
  );
}

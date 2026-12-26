"use client";

import { ShieldCheckIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import QRCode from "qrcode";
import { useRef, useState } from "react";

import { authClient } from "@/auth/client";
import { AppCodeInput } from "@/components/factor-code-input";
import {
  Callout,
  Disclosure,
  Field,
  FormMessage,
  Timeline,
  TimelineItem,
} from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFailureText, useReach } from "@/components/use-reach";
import { SIGNED_OUT } from "@/lib/action-failure";
import { othersStillIn, secondStepRefusal } from "@/lib/second-step";

type Stage =
  | { step: "idle" }
  | { step: "scan"; qrDataUrl: string; totpUri: string; backupCodes: string[] }
  | { step: "done"; backupCodes: string[]; othersIn: boolean };

/**
 * TOTP enrolment, as three states that look like three states.
 *
 * The middle one is where people give up, so it is drawn as a numbered
 * rail: scan, keep the backup codes, prove it works. The codes sit in
 * an info Callout in the mono face with tabular figures — they are
 * transcribed by hand, and a proportional 0/O is how a password
 * manager ends up with a code that does not work.
 */
export function TotpEnrollment({ enabled }: { enabled: boolean }) {
  const t = useTranslations("account.totp");
  const router = useRouter();
  const reach = useReach();
  const failure = useFailureText();
  const codeField = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [stage, setStage] = useState<Stage>({ step: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (enabled && stage.step === "idle") {
    return (
      <p className="inline-flex items-center gap-2 text-sm text-(--tone-success-fg)">
        <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0" />
        {t("activeSummary")}
      </p>
    );
  }

  async function begin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const answer = await reach(() => authClient.twoFactor.enable({ password }));
    setBusy(false);
    if ("unreached" in answer) {
      setError(answer.message);
      return;
    }
    const { data, error: err } = answer;
    if (err?.code === "FACTOR_ALREADY_ENROLLED") {
      // The factor guard (by its code, not the bare 403 an origin check
      // also answers): this account was enrolled since the page was drawn
      // (another tab, another device). Say so in the reader's language
      // until the redraw replaces the form with the enrolled summary.
      setError(t("alreadyEnrolled"));
      router.refresh();
      return;
    }
    if (err || data?.method !== "totp") {
      setError(
        err?.code === "INVALID_PASSWORD"
          ? t("wrongPassword")
          : err?.status === 429
            ? t("tooManyAttempts")
            : err?.status === 401
              ? failure({ digest: SIGNED_OUT })
              : t("startFailed"),
      );
      return;
    }
    // The row already exists server-side, so a QR failure must still
    // hand over the URI and the codes rather than throwing out of the
    // handler and discarding the only copy of both. Same guard the ops
    // enrolment carries.
    let qrDataUrl = "";
    try {
      qrDataUrl = await QRCode.toDataURL(data.totpURI, { width: 220 });
    } catch {
      setError(t("qrFailed"));
    }
    setStage({
      step: "scan",
      qrDataUrl,
      totpUri: data.totpURI,
      backupCodes: data.backupCodes,
    });
    setPassword("");
  }

  // The refused code keeps its place, selected: typing the next one replaces it.
  function refuseCode(message: string) {
    setError(message);
    codeField.current?.focus();
    codeField.current?.select();
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (stage.step !== "scan") return;
    setBusy(true);
    setError(null);
    const answer = await reach(() => authClient.twoFactor.verifyTotp({ code }));
    setBusy(false);
    if ("unreached" in answer) {
      refuseCode(answer.message);
      return;
    }
    const { data, error: err } = answer;
    if (!err) {
      setStage({ step: "done", backupCodes: stage.backupCodes, othersIn: othersStillIn(data) });
      router.refresh();
      return;
    }
    switch (secondStepRefusal(err)) {
      case "signedIn":
        // Enrolled since this tab's start, in another one. Whose backup codes
        // the account now has is not known, so the ones on this screen are not
        // handed out as its own: new ones are a press away.
        setStage({ step: "idle" });
        setError(t("alreadyEnrolled"));
        router.refresh();
        return;
      case "over":
        // Nobody is signed in here any more. Turning it on gives this browser a
        // new sign-in and ends the old one, so an earlier press nobody answered
        // may have done just that: the codes above would be the account's.
        return refuseCode(t("signedOut"));
      case "wait":
      case "tries":
      case "locked":
        // The per-IP limiter, or the factor guard's daily cap on a first
        // enrolment's confirmation (slice 83). Not a wrong code.
        return refuseCode(t("tooManyAttempts"));
      case "wrong":
        return refuseCode(t("mismatch"));
      case "server":
        return refuseCode(failure({ digest: "server" }));
    }
  }

  if (stage.step === "scan") {
    return (
      <div className="flex flex-col gap-4">
        <Timeline>
          <TimelineItem node={<span className="text-2xs font-semibold">{1}</span>}>
            <div className="flex flex-col gap-3">
              <p className="text-sm font-medium">{t("scan")}</p>
              {stage.qrDataUrl ? (
                <div className="w-fit rounded-card border border-border bg-card p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element -- data URL */}
                  <img src={stage.qrDataUrl} alt={t("qrAlt")} width={220} height={220} />
                </div>
              ) : null}
              <Disclosure label={t("cantScan")} className="-ml-2.5">
                <code className="num-id block break-all font-mono text-xs text-muted-foreground">
                  {stage.totpUri}
                </code>
              </Disclosure>
            </div>
          </TimelineItem>

          <TimelineItem node={<span className="text-2xs font-semibold">{2}</span>}>
            <Callout tone="info" title={t("backupTitle")}>
              <ul className="num-id mt-1 grid grid-cols-2 gap-x-6 font-mono text-xs">
                {stage.backupCodes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </Callout>
          </TimelineItem>

          <TimelineItem node={<span className="text-2xs font-semibold">{3}</span>} last>
            <form onSubmit={verify} className="flex flex-wrap items-end gap-3">
              <Field label={t("codePlaceholder")} htmlFor="totp-code">
                <AppCodeInput
                  ref={codeField}
                  id="totp-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="otp-field w-32"
                />
              </Field>
              <Button type="submit" disabled={busy}>
                {busy ? t("verifying") : t("activate")}
              </Button>
            </form>
          </TimelineItem>
        </Timeline>
        {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
      </div>
    );
  }

  if (stage.step === "done") {
    // The codes are carried into this stage and were, until 2026-09-10,
    // silently dropped here: the success message replaced the only copy
    // the user would ever be shown. Nothing in this product could
    // reissue them, so a reader who had not transcribed them from the
    // previous screen had simply lost them. Keep them on screen.
    return (
      <div className="flex flex-col gap-4">
        <FormMessage state={{ ok: true, message: stage.othersIn ? t("doneOthersIn") : t("done") }} />
        <Callout tone="info" title={t("backupTitle")}>
          <p className="text-sm">{t("backupKeep")}</p>
          <ul className="num-id mt-2 grid grid-cols-2 gap-x-6 font-mono text-xs">
            {stage.backupCodes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </Callout>
      </div>
    );
  }

  return (
    <form onSubmit={begin} className="flex flex-col gap-4">
      <Field label={t("confirmPassword")} htmlFor="totp-password" hint={t("confirmPasswordHint")}>
        <Input
          id="totp-password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="max-w-xs"
        />
      </Field>
      <Button type="submit" disabled={busy} className="self-start">
        <ShieldCheckIcon />
        {busy ? t("starting") : t("enrol")}
      </Button>
      {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
    </form>
  );
}

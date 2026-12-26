"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import type { authClient } from "@/auth/client";
import { AppCodeInput, FactorCodeInput } from "@/components/factor-code-input";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { asBackupCode } from "@/lib/backup-code";
import { secondStepRefusal } from "@/lib/second-step";

/** Where the code comes from: the app on the phone, or the codes saved for the day it is gone. */
export type CodeFrom = "app" | "backup";

/**
 * THE SECOND STEP OF A SIGN-IN, on the staff's page and the console's: a code
 * from the authenticator app, or one of the backup codes (the whole-project
 * review's item 10).
 *
 * The codes had been handed out since the day two-factor was, with the promise
 * that they are the way back in after a lost phone, and neither page had a
 * field that would take one. The only owner of a workspace was one lost phone
 * away from a repair by hand in the database.
 *
 * THERE IS ALWAYS A WAY ON. A sign-in ends by itself, ten minutes after the
 * password or at the fifth wrong code, and from then on no code is right. The
 * page goes back to the password and says so (`onStartOver`), and "Start over"
 * stands there for whoever wants to before that.
 *
 * What happens after a code was taken is the page's (`onSignedIn`): somebody
 * who came in on a backup code has one fewer and perhaps no phone, and is told
 * what to do about it before going on. Whoever has signed in meanwhile in another
 * tab goes on as well, with no code spent.
 */
export function SecondStep({
  client,
  from,
  onFrom,
  onSignedIn,
  onStartOver,
}: {
  client: { readonly twoFactor: Pick<(typeof authClient)["twoFactor"], "verifyTotp" | "verifyBackupCode"> };
  from: CodeFrom;
  onFrom: (next: CodeFrom) => void;
  onSignedIn: (spentBackupCode: boolean) => void;
  /**
   * Back to the password; `why` is what to tell somebody who did not ask for
   * it. Never rejects. The buttons stay off until it is there.
   */
  onStartOver: (why: string | null) => void | Promise<void>;
}) {
  const t = useTranslations("auth.login");
  const tFailure = useTranslations("common.failure");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  async function startOver(why: string | null) {
    setBusy(true);
    await onStartOver(why);
    setBusy(false);
  }

  /** The code stays, selected: the next one is typed over it, and Enter sends the same one again. */
  function refuse(message: string) {
    setBusy(false);
    setError(message);
    field.current?.focus();
    field.current?.select();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let refused: { status: number; code?: string | undefined } | null;
    try {
      ({ error: refused } =
        from === "app"
          ? await client.twoFactor.verifyTotp({ code })
          : await client.twoFactor.verifyBackupCode({ code: asBackupCode(code) }));
    } catch {
      // The auth client throws when nobody answered (`login-form.tsx` says why).
      return refuse(t("unreachable"));
    }
    // Still busy: the page is on its way elsewhere, and a second press would be
    // told that this sign-in is over.
    if (!refused) return onSignedIn(from === "backup");
    switch (secondStepRefusal(refused)) {
      case "signedIn":
        return onSignedIn(false);
      case "over":
        return startOver(t("codeOver"));
      case "tries":
        return startOver(t("codeTries"));
      case "locked":
        return refuse(t("codeLocked"));
      case "wait":
        return refuse(t("tooMany"));
      case "server":
        return refuse(tFailure("server"));
      case "wrong":
        return refuse(from === "app" ? t("invalidCode") : t("invalidBackupCode"));
    }
  }

  // `autoFocus`, deliberately: the password form, or the other field, has just
  // gone from under the button that was pressed, and the code is the one place
  // to go next. No dialog that returns focus is rendered here, which is the
  // keymap test's concern.
  const common = {
    ref: field,
    required: true,
    autoFocus: true,
    value: code,
    className: "otp-field h-10 text-lg",
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {from === "app" ? (
        <Field key="app" label={t("totpLabel")} htmlFor="totp">
          <AppCodeInput {...common} id="totp" onChange={(e) => setCode(e.target.value)} />
        </Field>
      ) : (
        <Field key="backup" label={t("backupLabel")} htmlFor="backup-code">
          {/* Not a "one-time-code" to the browser: a password manager would
              fill in the app's six digits. */}
          <FactorCodeInput
            {...common}
            id="backup-code"
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
      )}
      <Button type="submit" size="lg" className="mt-2 w-full" disabled={busy}>
        {busy ? t("verifying") : t("verify")}
      </Button>
      <div className="flex flex-col gap-1">
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="w-full"
          disabled={busy}
          onClick={() => {
            setCode("");
            setError(null);
            onFrom(from === "app" ? "backup" : "app");
          }}
        >
          {from === "app" ? t("useBackup") : t("useApp")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="w-full"
          disabled={busy}
          onClick={() => startOver(null)}
        >
          {t("startOver")}
        </Button>
      </div>
      {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
    </form>
  );
}

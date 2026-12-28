"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useReach } from "@/components/use-reach";
import type { ClientMailChoice } from "@/notify/client-mail-choice";
import { CLIENT_MAILS, type ClientMail } from "@/notify/client-mails";

import { setClientMailAction } from "./unsubscribe/[token]/actions";

/**
 * WHICH EMAILS A CLIENT'S PERSON GETS (slice 152; founder decisions C69 and C119
 * (c)): a row for each of the two, what it is and when it comes, and one button that
 * stops it or starts it again. The page a mail's last line opens and the one in the
 * portal show the same two rows, so that whoever stops one also learns of the other.
 *
 * A REAL PRESS: neither page changed anything when it was drawn. Starting one again
 * works only for the person themselves, signed in to their portal (C69: nobody at the
 * agency may; the link alone could have reached the agency's mailbox in a reply), so a
 * press without that session is told to sign in, and is brought back `here`. The
 * button is called from a click rather than as a `<form action>` (AGENTS.md), and
 * pressing again is safe either way: a change that was made already changes nothing.
 */
export function MailChoices({
  token,
  choice,
  agency,
  here,
}: {
  /** The person's own signed link (`client-mail-token.ts`): all the action needs to know. */
  token: string;
  choice: ClientMailChoice;
  agency: string;
  /** This page's address, to come back to from the sign-in form. */
  here: string;
}) {
  const t = useTranslations("clientEmails");
  const reach = useReach();
  const [wants, setWants] = useState(choice.wants);
  const [busy, setBusy] = useState<ClientMail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  // What a press led to is said aloud too: what the page opened with is on it.
  const [said, setSaid] = useState("");

  const describe = (mail: ClientMail, on: boolean): string =>
    on ? (choice.sent[mail] ? t(`${mail}.hint`, { agency }) : t("notSent", { agency })) : t("stopped");

  async function flip(mail: ClientMail) {
    if (busy !== null) return;
    setBusy(mail);
    setError(null);
    setSignIn(false);
    // Emptied first: the same words a second time would be no change, and pass in silence.
    setSaid("");
    const result = await reach(() => setClientMailAction(token, mail, !wants[mail]));
    setBusy(null);
    if (result.ok) {
      setWants((now) => ({ ...now, [mail]: result.on }));
      setSaid(`${t(`${mail}.title`)}. ${describe(mail, result.on)}`);
    } else if ("unreached" in result) setError(result.message);
    else if (result.reason === "signIn") {
      setSignIn(true);
      setSaid(t("signInToStart"));
    } else setError(t(result.reason));
  }

  return (
    <div className="flex flex-col gap-4">
      <ul data-slot="mail-choices" className="divide-y divide-border rounded-lg border border-border bg-card">
        {CLIENT_MAILS.map((mail) => (
          <li key={mail} data-mail={mail} data-on={wants[mail]} className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
            <div className="flex min-w-0 flex-1 basis-52 flex-col gap-1">
              <p className="text-sm font-medium text-foreground">{t(`${mail}.title`)}</p>
              <p className="text-sm text-muted-foreground">{describe(mail, wants[mail])}</p>
            </div>
            <Button
              type="button"
              variant="outline"
              aria-label={t(wants[mail] ? "stopThis" : "startThis", { email: t(`${mail}.title`) })}
              aria-disabled={busy !== null}
              onClick={() => flip(mail)}
            >
              {t(wants[mail] ? "stop" : "start")}
            </Button>
          </li>
        ))}
      </ul>
      {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
      {signIn ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">{t("signInToStart")}</p>
          <Button asChild variant="outline">
            <Link href={`/portal/login?next=${encodeURIComponent(here)}`} prefetch={false}>
              {t("signIn")}
            </Link>
          </Button>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("always")}</p>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}

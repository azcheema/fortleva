"use client";

import { LogInIcon, OctagonAlertIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect } from "react";

import { PageState } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { actionFailure } from "@/lib/action-failure";

/**
 * What stands in a page's place when it could not be drawn. The digest is the
 * log correlation key.
 *
 * Two causes are not faults and "Try again" cannot cure them, so they get their
 * own words and their own button: the session ended (a form says so itself and
 * stays, `useReach`; this is for a page that was re-drawn after it ended), and
 * a deploy the open page is older than. Both leave through a full page load:
 * the router's memory belongs to the member who is gone, or to the old build.
 */
export function PageError({
  error,
  retry,
  home,
  login,
}: {
  error: Error & { digest?: string };
  /** Next's `retry`: fetches the page again. (`reset` only draws the same failure once more.) */
  retry: () => void;
  /** Where "Go to Home" leads on this plane. */
  home: string;
  /** This plane's sign-in page. */
  login: string;
}) {
  const t = useTranslations("shell.error");
  useEffect(() => {
    console.error(error);
  }, [error]);

  const failure = actionFailure(error);
  if (failure === "signedOut") {
    const signIn = () => {
      const { pathname, search } = window.location;
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load is the point, above
      window.location.assign(`${login}?next=${encodeURIComponent(pathname + search)}`);
    };
    return (
      <PageState
        variant="forbidden"
        icon={LogInIcon}
        title={t("signedOut.title")}
        body={t("signedOut.body")}
        primary={<Button onClick={signIn}>{t("signedOut.action")}</Button>}
      />
    );
  }
  if (failure === "updated") {
    return (
      <PageState
        variant="filtered"
        icon={RefreshCwIcon}
        title={t("updated.title")}
        body={t("updated.body")}
        primary={<Button onClick={() => window.location.reload()}>{t("updated.action")}</Button>}
      />
    );
  }

  return (
    <PageState
      variant="forbidden"
      icon={OctagonAlertIcon}
      title={t("title")}
      body={
        // The promise and the thing promised live in the SAME guard: the
        // copy said "note the reference below" unconditionally while the
        // digest block rendered only when Next had one to give.
        [
          t("description"),
          ...(error.digest
            ? [t("referenceHint"), t("reference", { digest: error.digest })]
            : []),
        ].join(" ")
      }
      primary={<Button onClick={() => retry()}>{t("retry")}</Button>}
      secondary={
        <Button asChild variant="outline">
          <Link href={home}>{t("home")}</Link>
        </Button>
      }
    />
  );
}

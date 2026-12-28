import { FileQuestionIcon } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { AuthShell } from "@/app/(tenant)/login/auth-shell";
import { PageState } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { ASKED_FOR_HEADER } from "@/config";
import { resolveAgencyName } from "@/i18n/resolve";

/** Whether a signed-in client asked for a page of their portal that is not there; the proxy says so, and only behind a sign-in. */
const isPortalPage = async (): Promise<boolean> =>
  /^\/portal(?:[/?]|$)/.test((await headers()).get(ASKED_FOR_HEADER) ?? "");

/** An address under `/portal` that no route answers to has the root's title otherwise, which is the staff app's. (Its home-screen file stays: for a missing page Next adds that after this answer.) */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await isPortalPage())) return {};
  const name = (await resolveAgencyName()) ?? (await getTranslations("auth.portal"))("name");
  return { title: { absolute: `${(await getTranslations("shell.notFound"))("title")} · ${name}` } };
}

/**
 * Root 404 (outside the member shell): the unauthenticated lockup as
 * chrome, and the SAME whole-page state every other dead end renders —
 * one 22px h1, on a card, with an action (UI.md §10.15 pattern 6).
 *
 * The action is "Sign in", not "Go to Home": every non-public route is
 * redirected to /login by the proxy (§7.3), so a Home button bounced an
 * anonymous visitor through a redirect to reach the page it should have
 * offered in the first place.
 *
 * A SIGNED-IN CLIENT gets the portal's *(slice 151)*: an invoice or a contract
 * that is not there (any more) ends here too, and "Sign in" led them to the
 * agency's own staff door.
 */
export default async function RootNotFound() {
  const t = await getTranslations("shell.notFound");
  if (await isPortalPage()) {
    const name = await resolveAgencyName();
    return (
      <AuthShell plane="portal" agency={name === null ? null : { name, privacyUrl: null }}>
        <PageState
          chrome="bare"
          variant="filtered"
          icon={FileQuestionIcon}
          title={t("title")}
          body={t("description")}
          primary={
            <Button asChild size="lg" className="w-full">
              <Link href="/portal" prefetch={false}>
                {t("portal")}
              </Link>
            </Button>
          }
        />
      </AuthShell>
    );
  }
  return (
    <AuthShell>
      <PageState
        chrome="bare"
        variant="filtered"
        icon={FileQuestionIcon}
        title={t("title")}
        body={t("description")}
        primary={
          <Button asChild size="lg" className="w-full">
            <Link href="/login">{t("signIn")}</Link>
          </Button>
        }
      />
    </AuthShell>
  );
}

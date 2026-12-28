import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";

import { ASKED_FOR_HEADER } from "@/config";
import { resolveAgencyName } from "@/i18n/resolve";

/**
 * WHAT THE CLIENT'S PLANE CALLS ITSELF in a tab and on a phone's home screen
 * (slice 151; founder decision C119 (a)): the agency's own name behind the
 * sign-in, "Client portal" before it. Before it, whoever holds the page may be
 * the client of another agency than the one that sent the link, so the name of
 * the sign-in this browser happens to have is not put on it: the page says whose
 * it is itself, where it can know.
 *
 * AND NOT THE STAFF APP'S FILE FOR A HOME SCREEN (`src/app/manifest.ts`, which
 * Next links from every page): it is called Fortleva and opens `/home`, so a
 * client who put the portal on their phone got an app with a name they had never
 * heard, that asked for a sign-in they do not have. With none, a phone keeps the
 * page itself, under the name below; and it opens as one, in the browser
 * (`capable: false`), where a file can be downloaded and there is a way back.
 *
 * It asks for no session and draws nothing: `/portal/login` stands under it
 * (`PortalFrame` says why the frame is not here).
 */
export async function generateMetadata(): Promise<Metadata> {
  const behindSignIn = (await headers()).has(ASKED_FOR_HEADER);
  const name =
    (behindSignIn ? await resolveAgencyName() : null) ?? (await getTranslations("auth.portal"))("name");
  return {
    title: { default: name, template: `%s · ${name}` },
    manifest: null,
    appleWebApp: { capable: false, title: name },
  };
}

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return children;
}

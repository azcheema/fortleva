import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requirePortalContext } from "@/portal/context";

import { PortalGuideView } from "./guide-view";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portal.guide");
  return { title: t("title") };
}

/**
 * `/portal/guide`: what is where in the client portal, and how the usual things
 * are done (slice 157). A route that decides only WHO is asking; the rest is
 * `<PortalGuideView>`, which `/view-as/guide` draws under a synthesised principal.
 */
export default async function PortalGuidePage() {
  const { principal, name } = await requirePortalContext();
  return <PortalGuideView principal={principal} name={name} />;
}

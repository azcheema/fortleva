import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { isUuid } from "@/db/context";
import { requireTenantContext } from "@/members/tenant-context";

import { OpenNotification } from "./open-notification";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("inbox") };
}

/**
 * `/inbox/open/<id>` — where a tap on a phone or browser notification lands
 * (Phase 5 slice 106; founder decision C74 (a)), and the link in a notification's
 * mail (slice 153). Both carry the id; the mail also the page it is about (`?to=`),
 * for a colleague it was forwarded to.
 *
 * THE GET CHANGES NOTHING (the reply address's confirm page's rule): the island
 * calls `openNotificationAction`, a server action, which finds the
 * notification among the signed-in person's own, marks it read and answers
 * where to go. Not an id → straight to the inbox.
 */
export default async function OpenNotificationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ to?: string | string[] }>;
}) {
  const { id } = await params;
  const { to } = await searchParams;
  await requireTenantContext();
  if (!isUuid(id)) redirect("/inbox");
  return <OpenNotification id={id} elsewhere={typeof to === "string" ? to : null} />;
}

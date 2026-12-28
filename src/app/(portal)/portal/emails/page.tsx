import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { Page, PageHeader } from "@/components/semantic";
import { readClientMailChoice } from "@/notify/client-mail-choice";
import { clientMailToken } from "@/notify/client-mail-token";
import { agencyFace } from "@/portal/agency";
import { requirePortalContext } from "@/portal/context";

import { MailChoices } from "../mail-choices";
import { PortalFrame } from "../portal-frame";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("clientEmails");
  return { title: t("title") };
}

/**
 * `/portal/emails` — which emails the person signed in gets (slice 152; founder
 * decision C119 (c): "each person can turn it off"), linked at the foot of every
 * page. A mail's own link opens the same choice without a sign-in
 * (`/portal/unsubscribe/<token>`); here is where somebody who stopped both, and so
 * has no mail with a link any more, finds their way back.
 *
 * It makes that very link for the session's own person, and the buttons do what they
 * do there. NOT UNDER VIEW-AS: whoever looks through a client's eyes changes nothing,
 * and this page is nothing but a setting of theirs.
 */
export default async function PortalEmailsPage() {
  const { principal, name } = await requirePortalContext();
  const t = await getTranslations("clientEmails");
  const token = clientMailToken("summary", principal.tenantId, principal.contactId);
  const choice = await readClientMailChoice(token);
  if (choice === null) notFound();
  const agency = await agencyFace(principal.tenantId);
  return (
    <PortalFrame name={name} principal={principal} nav="emails">
      <Page>
        <div className="flex flex-col gap-6">
          <PageHeader title={t("title")} description={t("lead", { agency: agency.name })} />
          <MailChoices token={token} choice={choice} agency={agency.name} here="/portal/emails" />
        </div>
      </Page>
    </PortalFrame>
  );
}

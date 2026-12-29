import { ChevronRightIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { GuideQuestion, onScreen } from "@/components/guide-question";
import { Page, PageHeader, SectionCard } from "@/components/semantic";
import { quoted } from "@/lib/guide-words";
import { portalCanSendLogins } from "@/modules/vault";
import { portalReadOrNull, type PortalCapability, type PortalPrincipal } from "@/portal";
import { listPortalProjects } from "@/projects/portal";

import { contractsShown } from "../contracts-shown";
import { invoicesShown } from "../invoices-shown";
import { PortalFrame, portalPages, type PortalPage } from "../portal-frame";
import { PORTAL_QUESTIONS, type Door } from "./guide";

/** What a page is for, in a line: its own first line where that says it, so that the two never differ. */
const LINES: Record<Exclude<PortalPage["key"], "guide">, string> = {
  home: "portal.guide.where.home",
  files: "portal.files.description",
  reports: "portal.reports.description",
  company: "portal.company.description",
  invoices: "portal.invoices.description",
  contracts: "portal.contracts.description",
  logins: "portal.guide.where.logins",
};

/**
 * `/portal/guide`, AS A COMPONENT (slice 157; founder decision C120 (d)): what is
 * where, and short answers to what a client asks. `/view-as/guide` draws it under
 * a synthesised principal and `e2e/view-as.spec.ts` compares the two, so nothing
 * in here reaches for a request context (`company-view.tsx` has the long form).
 *
 * THEIR OWN PAGES AND THEIR OWN QUESTIONS. The pages are the menu's (`portalPages`);
 * a question about something that is not open to this reader is left out, and
 * nothing says that it was: why it is not is the agency's business
 * (`src/portal/render.ts`).
 */
export async function PortalGuideView({ principal, name }: { principal: PortalPrincipal; name: string }) {
  const t = await getTranslations("portal.guide");
  const tAll = await getTranslations();
  const draw = (path: string) => tAll(path as Parameters<typeof tAll>[0]);

  // Each asked as the page behind it asks, one after another: every ask is a contact transaction of its own.
  const projectsFor = (capability: PortalCapability) =>
    portalReadOrNull("listPortalProjects", () => listPortalProjects(principal, capability));
  const pages = await portalPages(principal);
  const open: Record<Door, boolean> = {
    requests: ((await projectsFor("portal.request.create"))?.length ?? 0) > 0,
    files: (await projectsFor("portal.document.upload")) !== null,
    approve: ((await projectsFor("portal.version.approve"))?.length ?? 0) > 0,
    invoices: await invoicesShown(principal),
    contracts: await contractsShown(principal),
    sendLogins: (await portalReadOrNull("portalCanSendLogins", () => portalCanSendLogins(principal))) === true,
  };

  return (
    <PortalFrame name={name} principal={principal} nav="guide">
      <Page>
        <div className="flex flex-col gap-6">
          <PageHeader title={t("title")} description={t("description")} />
          <SectionCard title={t("whereTitle")} contentClassName="p-0">
            <ul data-slot="portal-guide-where" className="divide-y divide-border">
              {pages.map((page) =>
                page.key === "guide" ? null : (
                  <li key={page.key}>
                    {/* No prefetch: drawn on the member plane too (View-as). */}
                    <Link
                      href={page.href}
                      prefetch={false}
                      data-page={page.key}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{draw(`portal.nav.${page.key}`)}</span>
                        <span className="block text-xs text-muted-foreground">{draw(LINES[page.key])}</span>
                      </span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </SectionCard>
          <SectionCard title={t("questionsTitle")} contentClassName="p-0">
            <ul data-slot="portal-guide-questions" className="divide-y divide-border">
              {PORTAL_QUESTIONS.filter((q) => !q.needs || open[q.needs]).map((q) => {
                const says = quoted(q.says, draw);
                return (
                  <GuideQuestion
                    key={q.id}
                    id={q.id}
                    ask={t(`questions.${q.id}` as Parameters<typeof t>[0], says as never)}
                    numbered={!q.facts}
                    steps={Array.from({ length: q.steps }, (_, i) =>
                      t.rich(`answers.${q.id}.s${i + 1}` as Parameters<typeof t>[0], { ...says, b: onScreen } as never),
                    )}
                  />
                );
              })}
            </ul>
          </SectionCard>
        </div>
      </Page>
    </PortalFrame>
  );
}

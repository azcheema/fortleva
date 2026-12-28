import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

import { Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { portalReadOrNull } from "@/portal";
import { requirePortalContext } from "@/portal/context";
import { listPortalProjects } from "@/projects/portal";

import { PortalFrame } from "../../portal-frame";
import { PortalTasksEmpty } from "../../task-list";
import { SendFilesForm } from "./send-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portal.files.send");
  return { title: t("title") };
}

/**
 * `/portal/files/send` — FILES WITHOUT A WORD (slice 153; founder decision C119 (b)).
 * A client leaves their logo, the texts, the pictures of the staff here instead of
 * mailing them; the people at the agency nearest to the project are told in their
 * inbox and by mail. What belongs to a wish or to an answer goes with it instead: a
 * request and a task's conversation take files too.
 *
 * A ROUTE OF ITS OWN, never a section of `/portal/files`, for the request form's
 * reason (`requests/new/page.tsx`): `/portal/files` is rendered by View-as under a
 * MEMBER session too, and only a contact can send anything. `?project=<id>` is the
 * project whose page the button was pressed on, chosen in the picker already: one
 * that is not on this client's list is still to be chosen (`which-project.ts`).
 *
 * THE EMPTY CASE IS THE PLANE'S UNIFORM ONE. A client without a single project here
 * may still send files about their company, so the page does not ask for one; it is
 * empty only where the read is refused (`portalReadOrNull`).
 */
export default async function SendFilesPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string | string[] }>;
}) {
  const { principal, name } = await requirePortalContext();
  const t = await getTranslations("portal.files.send");
  const { project: about } = await searchParams;
  const projects = await portalReadOrNull("listPortalProjects", () =>
    listPortalProjects(principal, "portal.document.upload"),
  );

  return (
    <PortalFrame name={name} principal={principal} nav="files">
      <Page width="form">
        <div className="flex flex-col gap-6">
          <PageHeader
            title={t("title")}
            description={t("description")}
            actions={
              <Button asChild variant="outline" size="sm">
                <Link href="/portal/files" prefetch={false}>
                  {t("back")}
                </Link>
              </Button>
            }
          />
          {projects === null ? (
            <PortalTasksEmpty />
          ) : (
            <SectionCard title={t("cardTitle")} description={t("cardDescription")}>
              <SendFilesForm projects={projects} about={typeof about === "string" ? about : ""} />
            </SectionCard>
          )}
        </div>
      </Page>
    </PortalFrame>
  );
}

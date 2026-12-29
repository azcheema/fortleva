import type { Metadata } from "next";
import { FileIcon, UploadIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { authorizedCodes } from "@/authz/authorize";
import { JumpLink } from "@/components/jump-link";
import { Callout, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { listDocuments } from "@/documents/service";
import { bounceMessage } from "@/lib/bounce";
import { requireTenantContext } from "@/members/tenant-context";

import { DocumentsTable } from "./documents-table";
import { UploadForm } from "./upload-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("files");
  return { title: t("shortTitle") };
}

/**
 * /files: every document the member may see — tenant-internal ones plus
 * client/project documents inside their scope. Uploads here are
 * tenant-internal; attaching to a client/project happens on that
 * client's or project's Files tab, which is also the only place
 * "Client can see" is a legal choice.
 */
export default async function FilesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { membership, actor } = await requireTenantContext();
  const error = await bounceMessage((await searchParams).error);
  const t = await getTranslations("files");
  const tCommon = await getTranslations("common");
  const ctx = { tenantId: membership.tenantId, actor };

  const [documents, caps] = await Promise.all([
    listDocuments(ctx),
    // Its own transaction, so it may run beside `listDocuments`. Inside
    // it, ONE resolution for the three codes — never three `isAuthorized`
    // legs on one connection (AGENTS.md's `Promise.all` trap).
    withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => {
      const held = await authorizedCodes(tx, actor, [
        "document:upload",
        "document:edit",
        "document:delete",
        "document:change_visibility",
      ]);
      return {
        canUpload: held.has("document:upload"),
        canDelete: held.has("document:delete"),
        canChangeVisibility: held.has("document:change_visibility"),
        // Asking a client to sign a deliverable off (Phase 3). This list
        // spans projects, so the portal switch is the service's to check.
        canRequestSignoff: held.has("document:edit"),
      };
    }),
  ]);

  const uploadButton = (
    <Button asChild size="sm">
      <JumpLink to="new-file">
        <UploadIcon />
        {t("upload.title")}
      </JumpLink>
    </Button>
  );

  return (
    <Page width="wide">
      {/* The h1 is the page noun; the workspace name lives in the header
          and in <title>, not in the heading of every route. */}
      <PageHeader
        title={t("shortTitle")}
        description={t("subtitle")}
        actions={caps.canUpload ? uploadButton : null}
      />

      {error ? (
        <Callout tone="danger" role="alert" className="mt-4">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1">{error}</span>
            {/* The banner names a failed action; it now also offers the
                two ways out instead of living in the layout for ever. */}
            {caps.canUpload ? (
              <Button asChild variant="outline" size="sm">
                <JumpLink to="new-file">{tCommon("retry")}</JumpLink>
              </Button>
            ) : null}
            <Button asChild variant="ghost" size="icon-sm">
              <Link href="/files" aria-label={tCommon("close")}>
                <XIcon />
              </Link>
            </Button>
          </span>
        </Callout>
      ) : null}

      <section className="mt-6">
        {documents.length === 0 ? (
          <SectionCard>
            <EmptyState
              variant="empty"
              icon={FileIcon}
              title={t("empty.title")}
              body={t("empty.description")}
              action={caps.canUpload ? uploadButton : null}
            />
          </SectionCard>
        ) : (
          <DocumentsTable
            documents={documents}
            returnTo="/files"
            showPlace
            canAddVersion={caps.canUpload}
            canDelete={caps.canDelete}
            canChangeVisibility={caps.canChangeVisibility}
            canRequestSignoff={caps.canRequestSignoff}
          />
        )}
      </section>

      {caps.canUpload ? (
        // Constrained to the form column: a 1440px card around a 512px
        // form reads as a missing second column.
        <div className="mt-6 max-w-(--content-form)">
          <SectionCard id="new-file" title={t("upload.title")}>
            <UploadForm />
          </SectionCard>
        </div>
      ) : null}
    </Page>
  );
}

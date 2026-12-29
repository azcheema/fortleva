import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { AuthzError } from "@/authz/errors";
import { isUuid } from "@/db/context";
import { Callout, EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { requireTenantContext } from "@/members/tenant-context";
import { contractVerbs, readContract, type ContractDetail } from "@/modules/contracts";

import { ContractReminders } from "./contract-reminders";
import { ContractDraftMenu } from "./draft-menu";
import { DraftEditor } from "./draft-editor";
import { SentContract } from "./sent-contract";
import { UploadedContract } from "./uploaded-contract";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("contracts.draft");
  return { title: t("pageTitle") };
}

const LINK =
  "rounded-sm text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * /contracts/[id] (Phase 4 slice 112; C84) — one contract. A DRAFT is its
 * editor: the details, the text, the fill-ins still in it, Preview PDF,
 * Delete draft for `contract:delete`, and Send for signature… for
 * `contract:send` (slice 112b). Once sent it is the sent contract: its
 * signatures, its PDFs, its text read-only, and its verbs (`SentContract`).
 * Signed ELSEWHERE (slice 112c, C86) it is that record: its file, its
 * details, Show to the client, Delete (`UploadedContract`). A SIGNED one with an
 * end date has "Remind before it ends" (slice 112c3, C87 (a) — `ContractReminders`). `contract:view` and the client in
 * DIRECT scope, else not found (the service decides; the page never says
 * which gate).
 */
export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { membership, actor } = await requireTenantContext();
  const ctx = { tenantId: membership.tenantId, actor };
  const t = await getTranslations("contracts.draft");
  const tStatus = await getTranslations("contracts.status");
  const tList = await getTranslations("contracts.list");
  const tCommon = await getTranslations("common");

  let contract: ContractDetail | null = null;
  try {
    contract = await readContract(ctx, id);
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
    if (e.reason === "NOT_FOUND") notFound();
  }
  if (!contract) {
    return (
      <Page>
        <PageHeader title={tList("title")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState variant="forbidden" title={tCommon("forbiddenTitle")} body={tList("noPermission")} />
          </SectionCard>
        </div>
      </Page>
    );
  }

  const verbs = await contractVerbs(ctx);
  const draft = contract.status === "DRAFT";
  const uploaded = contract.origin === "UPLOADED";
  const signerGone = contract.signerContactId !== null && contract.signer === null;

  return (
    <Page>
      <div className="mb-2">
        <Link href="/contracts" className={LINK}>
          {t("back")}
        </Link>
      </div>
      <PageHeader
        title={contract.title}
        description={
          contract.templateName
            ? `${contract.client.name} · ${t("fromTemplate", { name: contract.templateName })}`
            : contract.client.name
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* One that nobody can sign waits for the team, as the list says it does. */}
            {contract.mustBeSentAgain || contract.signerShutOut ? (
              <Badge variant="caution" data-testid="contract-status">
                {tList(contract.mustBeSentAgain ? "sendAgain" : "shutOut")}
              </Badge>
            ) : (
              <Badge variant={draft ? "neutral" : "brand"} data-testid="contract-status">
                {draft ? t("draftBadge") : tStatus(contract.status)}
              </Badge>
            )}
            {uploaded ? (
              <Badge variant="neutral" data-testid="contract-signed-elsewhere">
                {t("signedElsewhere")}
              </Badge>
            ) : null}
            {draft && verbs.delete ? <ContractDraftMenu contractId={contract.id} /> : null}
          </div>
        }
      />
      <div className="mt-6 flex flex-col gap-4">
        {contract.supersedes || contract.supersededBy ? (
          <p className="text-sm text-muted-foreground" data-testid="contract-versions">
            {contract.supersedes ? (
              <Link href={`/contracts/${contract.supersedes.id}`} className={LINK}>
                {t("replaces", { version: contract.supersedes.version })}
              </Link>
            ) : null}
            {contract.supersedes && contract.supersededBy ? " · " : null}
            {contract.supersededBy ? (
              <Link href={`/contracts/${contract.supersededBy.id}`} className={LINK}>
                {t("replacedBy", { version: contract.supersededBy.version })}
              </Link>
            ) : null}
          </p>
        ) : null}
        {uploaded ? (
          <UploadedContract
            contractId={contract.id}
            stored={{
              title: contract.title,
              signedOn: contract.signedOn ?? "",
              startsOn: contract.startsOn ?? "",
              endsOn: contract.endsOn ?? "",
            }}
            shown={contract.shownToClient}
            canEdit={verbs.edit}
            canShow={verbs.send}
            canDelete={verbs.delete}
          />
        ) : null}
        {!draft && !uploaded ? (
          <SentContract
            contractId={contract.id}
            status={contract.status}
            body={contract.body}
            signatures={contract.signatures}
            hasSignedPdf={contract.hasSignedPdf}
            contentSha256={contract.contentSha256}
            canSend={verbs.send}
            canCreate={verbs.create}
            replaced={contract.supersededBy !== null}
            mustBeSentAgain={contract.mustBeSentAgain}
            signerShutOut={contract.signerShutOut}
          />
        ) : null}
        {/* A signed contract with an end: "Remind before it ends" (slice 112c3, C87 (a)). */}
        {contract.status === "SIGNED" && contract.endsOn !== null ? (
          <ContractReminders contractId={contract.id} stoppedAt={contract.remindersStoppedAt} canEdit={verbs.edit} />
        ) : null}
        {draft && signerGone ? <Callout tone="caution" title={t("signerGone")} /> : null}
        {/* Never keyed on the row's `updated_at`: a save must not remount the
            editor and drop what was typed meanwhile (the code review's medium). */}
        {draft ? (
        <DraftEditor
          contractId={contract.id}
          updatedAt={contract.updatedAt.toISOString()}
          initial={{
            title: contract.title,
            signerContactId: contract.signer ? contract.signer.id : "",
            language: contract.language,
            startsOn: contract.startsOn ?? "",
            endsOn: contract.endsOn ?? "",
          }}
          // A signer who is no longer a contact starts the form at "not chosen"
          // while the row still names them: the form is dirty from the start,
          // and Save clears it (the code review's low).
          stored={{
            title: contract.title,
            signerContactId: contract.signerContactId ?? "",
            language: contract.language,
            startsOn: contract.startsOn ?? "",
            endsOn: contract.endsOn ?? "",
          }}
          initialBody={contract.body}
          initialRemaining={contract.remainingFillIns}
          signers={contract.signers}
          signer={contract.signer}
          canEdit={draft && verbs.edit}
          canSend={verbs.send}
        />
        ) : null}
      </div>
    </Page>
  );
}

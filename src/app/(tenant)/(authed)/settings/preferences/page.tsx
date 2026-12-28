import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { effectivePermissions } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { enrolUrl } from "@/authz/redirects";
import { EmptyState, Page, PageHeader, SectionCard } from "@/components/semantic";
import { withTenant } from "@/db";
import { parseEntitlements } from "@/entitlements/resolver";
import { requireTenantContext } from "@/members/tenant-context";
import { readGivenUpMail } from "@/notify/given-up";
import { readReplyAddressSettings } from "@/notify/reply-address";
import { readCompanyFaceCard } from "@/preferences/company";
import { getPreferences, type TenantPreferences } from "@/preferences/service";

import { CompanyFaceCard } from "./company-face-card";
import { ReplyAddressCard } from "./reply-address-card";
import { UnsentMailCard } from "./unsent-mail-card";

import {
  ClientMailPreferencesForm,
  FormatPreferencesForm,
  ModuleToggles,
  RegionalPreferencesForm,
  OnboardingPreferencesForm,
  ReportPreferencesForm,
  TimePreferencesForm,
} from "./preference-forms";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("preferences") };
}

/**
 * /settings/preferences (PLAN.md Phase 2): workspace locale, timezone,
 * week start, ISO weeks, duration style, currency (settings:edit) and
 * the tenant's own module switches (settings:manage_modules ✦).
 * settings:view sees everything read-only.
 */
export default async function PreferencesPage() {
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("settings.preferences");
  const tCommon = await getTranslations("common");

  let prefs: TenantPreferences | null = null;
  try {
    prefs = await getPreferences({ tenantId: membership.tenantId, actor });
  } catch (e) {
    if (!(e instanceof AuthzError)) throw e;
  }
  if (!prefs) {
    return (
      <Page width="form">
        <PageHeader title={t("title")} />
        <div className="mt-6">
          <SectionCard>
            <EmptyState
              variant="forbidden"
              title={tCommon("forbiddenTitle")}
              body={t("noPermission")}
            />
          </SectionCard>
        </div>
      </Page>
    );
  }

  const { held, entitled } = await withTenant(
    membership.tenantId,
    { type: "member", id: membership.memberId },
    async (tx) => {
      const [held, tenant] = await Promise.all([
        effectivePermissions(tx, actor.memberId),
        tx.tenant.findFirst({ where: { id: membership.tenantId }, select: { entitlements: true } }),
      ]);
      return { held, entitled: parseEntitlements(tenant?.entitlements).modules };
    },
  );
  const company = await readCompanyFaceCard({ tenantId: membership.tenantId, actor });
  const replies = await readReplyAddressSettings({ tenantId: membership.tenantId, actor });
  const unsent = await readGivenUpMail({ tenantId: membership.tenantId, actor }, await getLocale());

  return (
    <Page width="form">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="mt-6 flex flex-col gap-4">
        {/* Slice 146: first, and only while there is any: the owners' notice opens it. */}
        {unsent && unsent.mails.length > 0 ? <UnsentMailCard list={unsent} /> : null}
        {/* Slice 151 (C119 (a)): what clients read this workspace is, changed with a code. */}
        <SectionCard title={t("company.title")} description={t("company.description")}>
          <CompanyFaceCard
            values={{ name: company.name, privacyUrl: company.privacyUrl }}
            portal={entitled.portal}
            editable={company.canEdit}
            hasFactor={actor.mfa?.enrolled === true}
            changed={company.changed ? { by: company.changed.by, at: company.changed.at.toISOString() } : null}
            enrolHref={enrolUrl("/settings/preferences")}
          />
        </SectionCard>
        <SectionCard title={t("regional")} description={t("regionalDescription")}>
          <RegionalPreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
        </SectionCard>
        <SectionCard title={t("formats")} description={t("formatsDescription")}>
          <FormatPreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
        </SectionCard>
        {/* 2T: only when the time module is on for this tenant. */}
        {entitled.time && prefs.modules.time ? (
          <SectionCard title={t("timeTitle")} description={t("timeDescription")}>
            <TimePreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
          </SectionCard>
        ) : null}
        {/* Phase 5 slice 100 (C68 (c), (f)): where replies to the workspace's mail go. */}
        <SectionCard title={t("replies.title")} description={t("replies.description")}>
          <ReplyAddressCard settings={replies} editable={held.has("settings:edit")} />
        </SectionCard>
        {/* Phase 5 slice 101 (C69 (d)): mail to the workspace's clients — whenever
            the plan includes the portal, switched on or not, so an agency can
            turn the summary off BEFORE it opens the portal to anyone. */}
        {entitled.portal ? (
          <SectionCard title={t("clientMail.title")} description={t("clientMail.description")}>
            <ClientMailPreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
          </SectionCard>
        ) : null}
        {/* Phase 7 slice 120 (C96 (b)): the monthly reports Fortleva drafts by
            itself — whenever the plan includes reports, switched on or not. */}
        {entitled.reports ? (
          <SectionCard title={t("reports.title")} description={t("reports.description")}>
            <ReportPreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
          </SectionCard>
        ) : null}
        {/* Phase 6 slice 121 (C97 (d)): the getting-started list on Home. */}
        <SectionCard title={t("onboarding.title")} description={t("onboarding.description")}>
          <OnboardingPreferencesForm prefs={prefs} editable={held.has("settings:edit")} />
        </SectionCard>
        <SectionCard title={t("modulesTitle")} description={t("modulesDescription")}>
          {/* ✦ code: shown to holders; a stale factor becomes step-up on the first flip. */}
          <ModuleToggles
            prefs={prefs}
            entitled={entitled}
            canManage={held.has("settings:manage_modules")}
          />
        </SectionCard>
      </div>
    </Page>
  );
}

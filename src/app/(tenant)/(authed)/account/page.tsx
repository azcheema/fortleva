import type { Metadata } from "next";
import { ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { LOW_BACKUP_CODES, backupCodesLeft, listOwnDevices } from "@/auth/account-security";
import { requireMemberSession } from "@/auth/session";
import { Callout, Page, PageHeader, SectionCard } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { withTenant } from "@/db";
import { isLocale } from "@/i18n/config";
import { getActiveMembership } from "@/members/tenant-context";
import { readPreferences } from "@/preferences/service";

import { ChangePasswordForm } from "./change-password-form";
import { LocaleForm } from "./locale-form";
import { NameForm } from "./name-form";
import { TimezoneForm } from "./timezone-form";
import { BackupCodes } from "./backup-codes";
import { DevicesCard } from "./devices-card";
import { ReplaceFactor } from "./replace-factor";
import { TotpEnrollment } from "./totp-enrollment";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("account");
  return { title: t("title") };
}

/**
 * /account: one column at form width (720px), security first.
 *
 * Two-factor carries its state as a badge in the card header — enabled
 * is a tick in the success tone, not enrolled is a triangle in the
 * caution tone — because "am I protected?" should be answerable from
 * the top of the card without reading a paragraph. Both states always
 * render; absence would be indistinguishable from a bug.
 *
 * Order is not fixed. A member sent here mid-action ("this needs
 * two-factor") arrives to do exactly one thing, so the two-factor card
 * comes first and the reason is a caution INSIDE it — the banner used
 * to say "enrol below" above a Change-password card, with the card it
 * meant 350px further down and nothing linking to it. It stays first once
 * two-factor is on: moved, it would be a new card, and the backup codes that
 * the last one had just handed out would be gone from the screen.
 *
 * Somebody who has just signed in with a backup code, because their phone is
 * gone, comes the same way (`?notice=lost_phone`, `/login`): to the same card
 * first, with the form that replaces the authenticator already open. If that
 * code was their last, the form has nothing to take, and the card says who can
 * help instead.
 *
 * Language and time zone are one "Regional" card: each was a card whose
 * only control repeated its own heading.
 */
export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string }>;
}) {
  const session = await requireMemberSession();
  const t = await getTranslations("account");
  const twoFactorEnabled =
    (session.user as { twoFactorEnabled?: boolean }).twoFactorEnabled ?? false;
  const userLocale = (session.user as { locale?: string | null }).locale;
  const notice = (await searchParams).notice;
  const lostPhone = notice === "lost_phone" && twoFactorEnabled;
  const sentHere = notice === "mfa_required" || lostPhone;
  const steppedUp = sentHere && !twoFactorEnabled;
  // Personal time zone lives on the active membership (Member.timezone);
  // the workspace default is the tenant's `ui.timezone` preference.
  const membership = await getActiveMembership(session);
  const workspaceTimezone = membership
    ? await withTenant(
        membership.tenantId,
        { type: "member", id: membership.memberId },
        async (tx) => (await readPreferences(tx, membership.tenantId)).timezone,
      )
    : null;

  // Slice 84 (C50): where the account is signed in, and — only once a
  // factor exists — how many backup codes are left (a count, never the
  // codes). Sequenced, not batched: two reads on the raw client.
  const now = new Date();
  const devices = await listOwnDevices(session.user.id, session.session.id);
  const codesLeft = twoFactorEnabled ? await backupCodesLeft(session.user.id) : null;
  const codesLow = codesLeft !== null && codesLeft <= LOW_BACKUP_CODES;
  // In on the last code, and the phone is gone: the form below takes neither.
  const stranded = lostPhone && codesLeft === 0;

  const totpCard = (
    <SectionCard
      title={t("totp.title")}
      description={twoFactorEnabled ? t("totp.enabled") : undefined}
      actions={
        twoFactorEnabled ? (
          <Badge variant="success">
            <ShieldCheckIcon aria-hidden="true" />
            {t("totp.badgeOn")}
          </Badge>
        ) : (
          <Badge variant="caution">
            <ShieldAlertIcon aria-hidden="true" />
            {t("totp.badgeOff")}
          </Badge>
        )
      }
      contentClassName="flex flex-col gap-4"
    >
      {/* The page's most consequential fact was its quietest: third-tier
          grey under the heading. It is a caution, and it belongs beside
          the control that resolves it. */}
      {!twoFactorEnabled ? (
        <Callout tone="caution" role={steppedUp ? "alert" : undefined}>
          {steppedUp ? t("mfaRequiredNotice") : t("totp.notEnrolled")}
        </Callout>
      ) : null}
      <TotpEnrollment enabled={twoFactorEnabled} />
      {codesLow ? (
        <Callout tone="caution" title={t("backupCodes.lowTitle", { count: codesLeft })}>
          {stranded ? t("backupCodes.noneLeftHint") : t("backupCodes.lowHint")}
        </Callout>
      ) : null}
      <BackupCodes enabled={twoFactorEnabled} />
      {twoFactorEnabled ? <ReplaceFactor accountId={session.user.id} startOpen={lostPhone && !stranded} /> : null}
    </SectionCard>
  );

  return (
    <Page width="form">
      <PageHeader title={t("security")} description={session.user.email} />

      <div className="mt-6 flex flex-col gap-4">
        {sentHere ? totpCard : null}

        <SectionCard title={t("password.title")} description={t("password.description")}>
          <ChangePasswordForm />
        </SectionCard>

        {sentHere ? null : totpCard}

        <DevicesCard devices={devices} now={now} />

        <SectionCard title={t("profile.title")} description={t("profile.description")}>
          <NameForm current={session.user.name ?? ""} />
        </SectionCard>

        <SectionCard title={t("regional.title")} description={t("regional.description")}>
          <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
            <LocaleForm current={isLocale(userLocale) ? userLocale : ""} />
            {membership && workspaceTimezone ? (
              <TimezoneForm current={membership.timezone} workspaceDefault={workspaceTimezone} />
            ) : null}
          </div>
        </SectionCard>
      </div>
    </Page>
  );
}

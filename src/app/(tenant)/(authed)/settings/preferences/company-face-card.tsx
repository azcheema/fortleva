"use client";

import { useTranslations } from "next-intl";

import { WORKSPACE_NAME_MAX } from "@/preferences/config";

import { ProtectedCard, type ProtectedField } from "../protected-card";
import { updateCompanyFaceAction } from "./actions";

/**
 * "YOUR COMPANY" (slice 151; founder decision C119 (a)): what the workspace's
 * clients read it is called, at the top of the portal and as the sender of
 * every mail, and the privacy page the foot of the portal links to. Changed
 * with the member's code typed in the form, every owner mailed
 * (`src/preferences/company.ts` says why). A plan without the portal has no
 * foot to link from.
 */
export function CompanyFaceCard({
  values,
  portal,
  editable,
  hasFactor,
  changed,
  enrolHref,
}: {
  values: { readonly name: string; readonly privacyUrl: string | null };
  portal: boolean;
  editable: boolean;
  hasFactor: boolean;
  changed: { readonly by: string | null; readonly at: string } | null;
  enrolHref: string;
}) {
  const t = useTranslations("settings.preferences.company");
  const fields: ProtectedField[] = [
    { name: "name", label: t("name"), kind: "text", maxLength: WORKSPACE_NAME_MAX, hint: t("nameHint"), wide: true },
    // People write "example.com/privacy", and the server adds the rest.
    ...(portal ? [{ name: "privacyUrl", label: t("privacy"), kind: "text", maxLength: 500, hint: t("privacyHint"), wide: true } as const] : []),
  ];
  return (
    <ProtectedCard
      testId="company-face"
      fields={fields}
      values={values}
      editable={editable}
      hasFactor={hasFactor}
      changed={changed}
      enrolHref={enrolHref}
      action={updateCompanyFaceAction}
      labels={{ change: t("change"), formLabel: t("title"), formIntro: t("formIntro"), save: t("save") }}
    />
  );
}

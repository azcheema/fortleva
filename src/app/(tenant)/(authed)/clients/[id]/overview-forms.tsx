"use client";

import { useLocale, useTranslations } from "next-intl";

import { AutoForm } from "@/components/auto-form";
import { InlineConfirm } from "@/components/inline-confirm";
import { FoldedRows, InlineEdit, Prop, PropList } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRun } from "@/components/use-run";
import type { ClientDetail } from "@/clients/service";
import { countryOptions } from "@/lib/countries";
import type { InlineEditOption } from "@/lib/inline-edit";

import { setClientArchivedAction, updateClientCardAction, updateClientNotesAction } from "./actions";

const VAT_PROFILES = ["SE_DOMESTIC", "EU_REVERSE_CHARGE", "OUTSIDE_SCOPE"] as const;

type CardFieldName =
  | "name"
  | "orgNr"
  | "vatNumber"
  | "vatProfile"
  | "countryCode"
  | "addressLine1"
  | "addressLine2"
  | "postalCode"
  | "city"
  | "billingEmail"
  | "invoiceLocale";

type CardField = {
  name: CardFieldName;
  label: string;
  kind: "text" | "select";
  /** Always shown, even when empty — the record cannot exist without it. */
  always?: true;
  options?: InlineEditOption[];
  /** Identifiers read in the mono face with lining figures (§10.7). */
  mono?: boolean;
  placeholder?: string;
  inputProps?: Omit<React.ComponentProps<"input">, "name" | "defaultValue" | "type" | "ref">;
};

/**
 * The company card is a RECORD, not a data-entry form (founder mandate
 * 1; UI.md rule 3). Eleven bordered inputs — most of them empty — made
 * the page read as a form someone abandoned halfway. Now every value is
 * text in a box geometrically identical to the control it becomes, and
 * only a click, Enter, Space or F2 turns one into that control.
 *
 * Two consequences of that, both deliberate:
 *  - the empty fields are behind ONE fold (`<FoldedRows>`), so the card leads
 *    with what is known about the client instead of with what is not;
 *  - the org. number leads, not the name — the name is already the h1
 *    60px above, and stating it twice in the first two lines of a page
 *    is the duplication this pass removes everywhere else.
 *
 * Since slice 158 it stands beside what is waiting, in a side column, as
 * the facts about a project do (`PropList`), and the country is chosen by
 * its name.
 */
export function ClientCardForm({
  client,
  country,
  editable,
}: {
  client: ClientDetail;
  /** The stored country, under the name the server gives it (`countryOptions`). */
  country: string | null;
  editable: boolean;
}) {
  const t = useTranslations("clients.overview");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const ro = !editable || client.status === "ARCHIVED";

  const valueOf = (name: CardFieldName): string => (client[name] as string | null) ?? "";

  const fields: CardField[] = [
    { name: "orgNr", label: t("orgNr"), kind: "text", always: true, mono: true },
    {
      name: "name",
      label: t("name"),
      kind: "text",
      always: true,
      inputProps: { required: true },
    },
    { name: "vatNumber", label: t("vatNumber"), kind: "text", mono: true },
    {
      name: "vatProfile",
      label: t("vatProfile"),
      kind: "select",
      placeholder: t("vatProfiles.none"),
      options: [
        { value: "", label: t("vatProfiles.none") },
        ...VAT_PROFILES.map((p) => ({ value: p, label: t(`vatProfiles.${p}`) })),
      ],
    },
    {
      name: "billingEmail",
      label: t("billingEmail"),
      kind: "text",
      inputProps: { inputMode: "email", autoComplete: "email" },
    },
    { name: "addressLine1", label: t("addressLine1"), kind: "text" },
    { name: "addressLine2", label: t("addressLine2"), kind: "text" },
    { name: "postalCode", label: t("postalCode"), kind: "text", mono: true },
    { name: "city", label: t("city"), kind: "text" },
    {
      name: "countryCode",
      label: t("countryCode"),
      kind: "select",
      options: [
        { value: "", label: tCommon("notSet") },
        ...countryOptions(locale, client.countryCode ? { code: client.countryCode, name: country ?? client.countryCode } : null),
      ],
    },
    {
      // Which language this client's invoices are printed in (C76 (e)).
      name: "invoiceLocale",
      label: t("invoiceLocale"),
      kind: "select",
      placeholder: t("invoiceLocales.unset"),
      options: [
        { value: "", label: t("invoiceLocales.byCountry") },
        { value: "sv", label: t("invoiceLocales.sv") },
        { value: "en", label: t("invoiceLocales.en") },
      ],
    },
  ];

  const row = (f: CardField) => {
    const value = valueOf(f.name);
    return (
      // What an invoice lacks is asked for by this name (`/clients/ID#client-addressLine1`).
      <Prop id={`client-${f.name}`} label={f.label}>
        <InlineEdit
          kind={f.kind}
          name={f.name}
          value={value}
          label={f.label}
          placeholder={f.placeholder ?? tCommon("notSet")}
          options={f.options}
          display={f.mono ? <span className="num-id truncate font-mono">{value}</span> : undefined}
          readOnly={ro}
          inputProps={f.inputProps}
          controlClassName={f.mono ? "num-id font-mono" : undefined}
        />
      </Prop>
    );
  };

  const isEmpty = (f: CardField) => !f.always && valueOf(f.name) === "";
  // Somebody who may not change them sees what there is, and nothing about what there is not.
  const shown = ro ? fields.filter((f) => !isEmpty(f)) : fields;

  return (
    <AutoForm action={updateClientCardAction}>
      <input type="hidden" name="clientId" value={client.id} />
      <FoldedRows
        key={client.id}
        more={tCommon("addDetails")}
        list={PropList}
        rows={shown.map((f) => ({ id: f.name, empty: f.always ? undefined : isEmpty(f), row: row(f) }))}
      />
    </AutoForm>
  );
}

/**
 * INTERNAL-only notes. The card header carries the VisibilityBadge, so
 * the field label here is for screen readers only: the promise that
 * only the team can read this is made once, loudly, and never in grey.
 *
 * Deliberately NOT an inline edit: a card whose whole purpose is
 * writing free text keeps its writing surface (WORKLIST §3.8).
 */
export function ClientNotesForm({ client }: { client: ClientDetail }) {
  const t = useTranslations("clients.overview");
  return (
    <AutoForm action={updateClientNotesAction} className="flex flex-col gap-2">
      <input type="hidden" name="clientId" value={client.id} />
      <Label htmlFor="c-notes" className="sr-only">
        {t("notes")}
      </Label>
      <Textarea
        id="c-notes"
        name="internalNotes"
        rows={5}
        defaultValue={client.internalNotes ?? ""}
        placeholder={t("notesPlaceholder")}
        readOnly={client.status === "ARCHIVED"}
      />
    </AutoForm>
  );
}

/**
 * Archiving rests at OUTLINE weight inside the page's danger footer;
 * the product's only solid --destructive fill is the "Yes" of the
 * question it asks (§5.9). It used to be a solid red button floating
 * right-aligned on the canvas outside any card.
 */
export function ArchiveClientControl({ client }: { client: ClientDetail }) {
  const t = useTranslations("clients.overview");
  const { pending, run } = useRun();
  const archived = client.status === "ARCHIVED";
  const flip = () => void run(() => setClientArchivedAction(client.id, !archived));
  return archived ? (
    <Button type="button" variant="outline" size="sm" disabled={pending} onClick={flip}>
      {t("unarchive")}
    </Button>
  ) : (
    <InlineConfirm
      label={t("archive")}
      question={t("archiveConfirm")}
      variant="outline"
      tone="danger"
      size="sm"
      pending={pending}
      onConfirm={flip}
    />
  );
}

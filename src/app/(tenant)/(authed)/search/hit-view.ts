import { getTranslations } from "next-intl/server";

import type { SearchHit } from "@/search/query";
import type { InvoiceForm, SearchEntityType } from "@/search/shape";

/** A hit as a page draws it: serialisable, and with a name even where the thing has only a number. */
export type HitView = {
  /** Unique per row. cmdk selects by string equality on `value`, so two rows sharing
   * one would both light up and Enter would fire the first — `type:id` cannot collide. */
  value: string;
  entityType: SearchEntityType;
  title: string;
  subtitle: string | null;
  href: string;
  stateCategory: string | null;
};

/** An invoice is called what its own page calls it. */
const INVOICE_TITLE = {
  invoice: "issued.title",
  creditNote: "issued.creditTitle",
  draft: "draft.title",
  creditDraft: "draft.creditTitle",
} as const satisfies Readonly<Record<InvoiceForm, string>>;

export async function hitViews(hits: readonly SearchHit[]): Promise<HitView[]> {
  const t = await getTranslations("invoices");
  return hits.map((h) => ({
    value: `${h.entityType}:${h.entityId}`,
    entityType: h.entityType,
    title: h.form === null ? h.title : t(INVOICE_TITLE[h.form], { number: h.title }),
    subtitle: h.subtitle,
    href: h.href,
    stateCategory: h.stateCategory,
  }));
}

import { getLocale, getTranslations } from "next-intl/server";

import type { ClientGlance } from "@/clients/glance";
import type { ClientDetail } from "@/clients/service";
import { FactTiles, type Fact } from "@/components/semantic";
import { formatMoney, formatShortDay } from "@/lib/format";
import { minorToNumber, type Owed } from "@/modules/invoicing";
import { RUNNING_PROJECT_STATUSES } from "@/modules/reports/portfolio-order";

/**
 * A CLIENT IN AT MOST FOUR FACTS (slice 158): their projects, their people, what they
 * have not paid and what they buy, in the strip a project's page has too (`FactTiles`).
 * Each is called what its tab is called, and leads there.
 */
export async function ClientFacts({
  client,
  glance,
  today,
}: {
  client: ClientDetail;
  glance: ClientGlance;
  /** The reader's day. */
  today: string;
}) {
  const [t, tTabs, locale] = await Promise.all([
    getTranslations("clients.overview.facts"),
    getTranslations("clients.tabs"),
    getLocale(),
  ]);
  const base = `/clients/${client.id}`;
  const facts: Fact[] = [];

  /** Nothing is there yet: what to do about it, for somebody who may, and for others that there is nothing. */
  const first = (may: boolean, page: string, form: string, words: string) =>
    may && client.status !== "ARCHIVED"
      ? { href: form, ghost: true, value: words, detail: null }
      : { href: page, value: t("none"), detail: null };

  if (client.caps.viewProjects) {
    const running: readonly string[] = RUNNING_PROJECT_STATUSES;
    const open = client.projects.filter((p) => running.includes(p.status)).length;
    const earlier = client.projects.length - open;
    facts.push({
      key: "projects",
      label: tTabs("projects"),
      ...(client.projects.length === 0
        ? first(client.caps.createProject, `${base}/projects`, `${base}/projects#new-project`, t("projectsFirst"))
        : {
            href: `${base}/projects`,
            value: open === 0 ? t("projectsNoneOpen") : t("projectsOpen", { count: open }),
            detail: earlier > 0 ? t("projectsEarlier", { count: earlier }) : null,
          }),
    });
  }

  const signIns = client.contacts.filter((c) => c.portalStatus === "ACTIVE").length;
  facts.push({
    key: "contacts",
    label: tTabs("contacts"),
    ...(client.contacts.length === 0
      ? first(client.caps.manageContactRecords, `${base}/contacts`, `${base}/contacts#new-contact`, t("peopleFirst"))
      : {
          href: `${base}/contacts`,
          value: t("people", { count: client.contacts.length }),
          // With the portal switched off nobody signs in, and nothing is said about who can.
          detail: !glance.portalOpen ? null : signIns > 0 ? t("peopleSignIn", { count: signIns }) : t("peopleNobody"),
        }),
  });

  if (glance.invoices) {
    const { any, drafts, unsent, unpaid, waiting, overdue } = glance.invoices;
    const money = (owed: readonly Owed[]) =>
      owed.map((o) => formatMoney(locale, minorToNumber(o.amount), o.currency)).join(" + ");
    const made = [
      drafts > 0 ? t("drafts", { count: drafts }) : null,
      unsent > 0 ? t("unsent", { count: unsent }) : null,
    ].filter((part): part is string => part !== null);
    facts.push({
      key: "invoices",
      label: tTabs("invoices"),
      ...(!any
        ? // The form stands on the invoices' own page, and opens on this client.
          first(client.caps.createInvoices, `${base}/invoices`, `/invoices?client=${client.id}#new-invoice`, t("invoicesFirst"))
        : unpaid.length === 0
          ? { href: `${base}/invoices`, value: t("nothingUnpaid"), detail: made.length > 0 ? made.join(" · ") : null }
          : {
              href: `${base}/invoices`,
              value: money(unpaid),
              detail:
                overdue.count === 0
                  ? t("unpaid")
                  : waiting.count === 0
                    ? t("unpaidLate")
                    : t("unpaidPartLate", { amount: money(overdue.owed) }),
              ...(overdue.count > 0 ? { tone: "danger" as const } : {}),
            }),
    });
  }

  if (glance.agreements) {
    const { any, active, next } = glance.agreements;
    facts.push({
      key: "agreements",
      label: tTabs("agreements"),
      ...(!any
        ? first(client.caps.createServices, `${base}/agreements`, `${base}/agreements#new-service`, t("agreementsFirst"))
        : {
            href: `${base}/agreements`,
            value: active === 0 ? t("agreementsNoneActive") : t("agreementsActive", { count: active }),
            detail:
              next === null
                ? null
                : t(next.what === "renews" ? "agreementRenews" : "agreementEnds", {
                    name: next.name,
                    date: formatShortDay(locale, next.on, today),
                  }),
          }),
    });
  }

  return <FactTiles label={t("label")} facts={facts} testId="client-facts" />;
}

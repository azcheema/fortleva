import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { Page, PageHeader } from "@/components/semantic";
import { requireTenantContext } from "@/members/tenant-context";
import type { VaultSearchGate } from "@/modules/vault";
import { search } from "@/search/query";
import { kindOfParam } from "@/search/shape";

import { hitViews } from "./hit-view";
import { SearchInput } from "./search-input";
import { SearchResults, type ResultsOutcome } from "./search-results";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("search") };
}

/**
 * `/search` (UI.md §3.1; DATA_MODEL.md §6.19).
 *
 * THE QUERY IS A SERVER PARAM, and the whole page re-renders for it —
 * the opposite of the backlog's filter chips, and for the same reason
 * the inbox's buckets are: there is no client-side copy of the corpus
 * to filter. Every keystroke that reaches here is a real query, which is
 * also why the input debounces before it navigates. `kind` is one too: a
 * kind alone, and more of it (its "Show more").
 *
 * The page holds no gate of its own. `search()` carries all of them —
 * the scope filter, the per-kind permission gate, the vault's door for
 * logins, and the hydrate that drops anything whose source is gone — so a
 * surface cannot forget one by rendering results it was handed.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const one = (name: string) => (typeof query[name] === "string" ? query[name] : "");
  const q = one("q");
  const only = kindOfParam(one("kind"));
  const { membership, actor } = await requireTenantContext();
  const t = await getTranslations("search");

  let outcome: ResultsOutcome = { kind: "idle" };
  if (q.trim().length > 0) {
    const found = await search({ tenantId: membership.tenantId, actor }, q, { only });
    outcome =
      found.kind !== "results"
        ? found
        : {
            kind: "results",
            hits: await hitViews(found.hits),
            more: [...found.more],
            vault: found.vault.state,
            vaultLock: vaultLockOf(found.vault),
          };
  }

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="mt-4 flex flex-col gap-4">
        <SearchInput initial={q} only={only} />
        <SearchResults q={q.trim()} only={only} outcome={outcome} />
      </div>
    </Page>
  );
}

/**
 * When the open vault this answer was searched under locks — and how long
 * that is on the SERVER's clock, which `VaultLockTimer` lays on the
 * browser's (as every vault page does, `vault-page.tsx`). Only an open
 * vault has one; the results draw the timer only over a login.
 */
function vaultLockOf(vault: VaultSearchGate): { locksAt: string; msLeft: number } | null {
  if (vault.state !== "open") return null;
  return { locksAt: vault.locksAt.toISOString(), msLeft: vault.locksAt.getTime() - Date.now() };
}

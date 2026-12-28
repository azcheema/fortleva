"use client";

import { LockIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { KIND_ICON, KIND_WORD } from "@/components/search-kinds";
import { EmptyState } from "@/components/semantic";
import { StatusIcon } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { VaultLockTimer, WhileVaultOpen } from "@/components/vault/vault-lock-timer";
import { STATUS_MAP, type StatusValue } from "@/lib/enum-map";
import { ONE_KIND_LIMIT, searchHref, type SearchEntityType } from "@/search/shape";

import type { HitView } from "./hit-view";

/**
 * The results list.
 *
 * FIVE STATES, and they are five because collapsing any two of them
 * lies to somebody (UI.md §5.8):
 *   idle        nothing typed yet          -> say what is searchable
 *   empty-query the query said nothing     -> ask for a real word
 *   too-many    not looked, for a minute   -> say so, and when again
 *   none        a real query, no matches   -> that is an answer
 *   results     rows
 * "the" and "no results" are the two that get conflated most easily,
 * and they mean opposite things to the person reading them.
 *
 * The order is the SERVER's and nothing here re-sorts it. Grouping is by
 * kind only for the heading; the rows inside a group keep the order they
 * arrived in. A kind there is more of says so, and shows it: the few best
 * of each looked like all there was (slice 154).
 */

export type ResultsOutcome =
  | { kind: "idle" }
  | { kind: "empty-query" }
  | { kind: "too-many" }
  | {
      kind: "results";
      hits: HitView[];
      /** The kinds there is more of than is here. */
      more: SearchEntityType[];
      /** The vault's verdict for this search (`search()`'s `vault`, C65). */
      vault: "open" | "locked" | "closed";
      /** When an open vault locks, on the server's clock — null unless open. */
      vaultLock: { locksAt: string; msLeft: number } | null;
    };

type ResultsProps = {
  q: string;
  /** One kind alone is asked for. */
  only: SearchEntityType | null;
  outcome: ResultsOutcome;
};

export function SearchResults(props: ResultsProps) {
  const t = useTranslations("vault.lock");
  const { outcome, only, q } = props;
  const results = outcome.kind === "results" ? outcome : null;
  // A login on screen means the vault is open: say until when, and LOCK
  // the page then (slice 97's security review). At the window's end, on
  // Back and on return `VaultLockTimer` has the page read again, as on
  // every vault page, and the server's answer then has no login in it;
  // with nobody to answer they go by themselves (`WhileVaultOpen`, below).
  const showsLogin = results?.hits.some((h) => h.entityType === "CREDENTIAL_ITEM") ?? false;
  const lock = showsLogin ? results!.vaultLock : null;
  return (
    <div className="flex flex-col gap-4">
      {/* Whatever the answer: the kind holds for the next word that is typed too. */}
      {only && outcome.kind !== "idle" ? <OnlyLine q={q} only={only} /> : null}
      {results?.vault === "locked" ? <VaultLockedLine /> : null}
      {lock ? <VaultLockTimer {...lock} locked={t("locked")} /> : null}
      <ResultsBody {...props} />
    </div>
  );
}

const LINK =
  "rounded-sm text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Which kind alone is shown, and the way back to everything. */
function OnlyLine({ q, only }: { q: string; only: SearchEntityType }) {
  const t = useTranslations("search");
  return (
    <p className="text-sm text-muted-foreground" data-testid="search-only">
      <span>{t("only", { kind: t(`types.${KIND_WORD[only]}`) })} </span>
      <Link href={searchHref(q, null)} className={LINK}>
        {t("all")}
      </Link>
    </p>
  );
}

/**
 * Logins were not searched because the vault is locked (founder decision
 * C65 (a)). Drawn on EVERY answered search by a member who could open the
 * vault — with results, with none — and never conditioned on a login
 * matching, so it says nothing about what the vault holds. The link is
 * the vault, whose door asks for the code.
 */
function VaultLockedLine() {
  const t = useTranslations("search.vaultLocked");
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="search-vault-locked">
      <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>
        <span>{t("line")} </span>
        <Link href="/vault" className={LINK}>
          {t("open")}
        </Link>
      </span>
    </p>
  );
}

function ResultsBody({ q, only, outcome }: ResultsProps) {
  const t = useTranslations("search");

  if (outcome.kind === "idle") {
    return (
      <EmptyState
        variant="filtered"
        // A plain magnifier. The `filtered` default is SearchXIcon — a
        // search with an X through it, i.e. "nothing found" — which is
        // the wrong thing to show before anything has been searched.
        icon={SearchIcon}
        title={t("idle.title")}
        body={t("idle.body")}
      />
    );
  }
  if (outcome.kind === "empty-query") {
    return (
      <EmptyState variant="filtered" title={t("vague.title")} body={t("vague.body")} />
    );
  }
  if (outcome.kind === "too-many") {
    return <EmptyState variant="filtered" icon={SearchIcon} title={t("tooMany.title")} body={t("tooMany.body")} />;
  }
  if (outcome.hits.length === 0) {
    // It names no kind it looked through: under a locked vault the line above says that
    // logins were not searched, and this must not say that none matched (C65 (a)).
    return <EmptyState variant="filtered" title={t("none.title")} body={t("none.body")} />;
  }

  // Grouped for the headings, in the order the kinds first appear — so
  // the highest-ranked kind leads, rather than a fixed list order.
  const groups: { type: SearchEntityType; hits: HitView[] }[] = [];
  for (const hit of outcome.hits) {
    const existing = groups.find((g) => g.type === hit.entityType);
    if (existing) existing.hits.push(hit);
    else groups.push({ type: hit.entityType, hits: [hit] });
  }

  return (
    <div data-testid="search-results" className="flex flex-col gap-6">
      {groups.map((group) => {
        const Icon = KIND_ICON[group.type];
        const kind = t(`types.${KIND_WORD[group.type]}`);
        const more = outcome.more.includes(group.type);
        const section = (
          <section key={group.type} data-kind={group.type}>
            <h2 className="eyebrow text-muted-foreground">{kind}</h2>
            <ul className="mt-2 overflow-hidden rounded-card border border-border bg-card">
              {group.hits.map((hit) => {
                const state = hit.stateCategory
                  ? STATUS_MAP.stateCategory[hit.stateCategory as StatusValue<"stateCategory">]
                  : null;
                return (
                  <li
                    key={hit.value}
                    data-testid="search-hit"
                    data-entity-type={hit.entityType}
                    className="border-b border-border last:border-b-0"
                  >
                    <Link
                      href={hit.href}
                      className="flex items-center gap-3 px-3 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-sm">{hit.title}</span>
                      {state ? (
                        <StatusIcon
                          name={state.icon}
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : null}
                      {/* A client's name can be long: it gives way, and leaves the title its room. */}
                      {hit.subtitle ? (
                        <span className="max-w-2/5 truncate text-xs text-muted-foreground tabular-nums">
                          {hit.subtitle}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
            {!more ? null : only === null ? (
              <Button asChild variant="ghost" size="sm" className="mt-1">
                <Link href={searchHref(q, group.type)} aria-label={t("moreOf", { kind })}>
                  {t("more")}
                </Link>
              </Button>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">{t("first", { count: ONE_KIND_LIMIT })}</p>
            )}
          </section>
        );
        return group.type === "CREDENTIAL_ITEM" && outcome.vaultLock ? (
          <WhileVaultOpen key={group.type} {...outcome.vaultLock}>
            {section}
          </WhileVaultOpen>
        ) : (
          section
        );
      })}
    </div>
  );
}

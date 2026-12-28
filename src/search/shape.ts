/**
 * The search vocabulary, free of any database import.
 *
 * `query.ts` reaches `@/db`, so anything a CLIENT component needs from
 * search has to live here instead: importing a VALUE from the service
 * pulls the Prisma client into the browser bundle and the build fails
 * on `Can't resolve 'dns'`. A type-only import is erased and would have
 * been fine — which is exactly why the split has to be by module rather
 * than by discipline, since the difference is invisible at the call
 * site. Same shape as `notify/weekly-reminder.ts` beside its job.
 */

/**
 * What can be found, IN THE ORDER OF TIES: two kinds that match equally well
 * are drawn in this order, the ones everything else hangs off first and what
 * somebody said about them last. Typing a client's name gives the client, their
 * projects and people, then the work, the papers and the money.
 *
 * Seven of them are fed into `search_index` by triggers (DATA_MODEL §6.19;
 * `CREDENTIAL_ITEM` since slice 97, read only through the vault's door). An
 * invoice, a contract, an agreement and an asset are read from their own tables
 * (slice 154): there are few of them, and two are written under a CONTACT's
 * principal, which a feed into the index would have to be let through for.
 */
export const SEARCH_ENTITY_TYPES = [
  "CLIENT",
  "PROJECT",
  "CONTACT",
  "WORK_ITEM",
  "DOCUMENT",
  "INVOICE",
  "CONTRACT",
  "AGREEMENT",
  "ASSET",
  "CREDENTIAL_ITEM",
  "COMMENT",
] as const;

export type SearchEntityType = (typeof SEARCH_ENTITY_TYPES)[number];

export const isSearchEntityType = (v: string): v is SearchEntityType =>
  (SEARCH_ENTITY_TYPES as readonly string[]).includes(v);

/** Each kind's word in the page's own address (`/search?q=acme&kind=invoices`). */
export const KIND_PARAM: Readonly<Record<SearchEntityType, string>> = {
  CLIENT: "clients",
  PROJECT: "projects",
  CONTACT: "contacts",
  WORK_ITEM: "tasks",
  DOCUMENT: "files",
  INVOICE: "invoices",
  CONTRACT: "contracts",
  AGREEMENT: "agreements",
  ASSET: "domains",
  CREDENTIAL_ITEM: "logins",
  COMMENT: "comments",
};

/** The kind an address names, or null: every kind. */
export const kindOfParam = (param: string | undefined): SearchEntityType | null =>
  SEARCH_ENTITY_TYPES.find((type) => KIND_PARAM[type] === param) ?? null;

/** Where a query's answers are: all of them, or one kind's. */
export const searchHref = (q: string, only: SearchEntityType | null): string =>
  `/search?q=${encodeURIComponent(q)}${only ? `&kind=${KIND_PARAM[only]}` : ""}`;

/** What an invoice is, for one that is found: it has a number, or none yet, and no name. */
export type InvoiceForm = "invoice" | "creditNote" | "draft" | "creditDraft";

/** Per kind while every kind is searched, so one noisy kind cannot crowd out the
 * rest (§6.19's "per-type capped UNION"); each says when there is more of it. */
export const PER_TYPE_LIMIT = 5;
/** …and while one is. */
export const ONE_KIND_LIMIT = 50;
/** The best of them, in the ⌘K list. */
export const PALETTE_LIMIT = 10;
/** Longer than this is not a query, it is a paste. */
export const MAX_QUERY_CHARS = 200;

import { resolveScope, type MemberActor } from "@/authz/authorize";
import { withTenant, type TenantDb } from "@/db";
import { accessibleCodes } from "@/entitlements/resolver";
import { normalized } from "@/lib/unicode";
import { liveLoginHits, vaultSearchGate, type VaultSearchGate } from "@/modules/vault";
import { allowLocal } from "@/ratelimit";

import {
  MAX_QUERY_CHARS,
  ONE_KIND_LIMIT,
  PER_TYPE_LIMIT,
  SEARCH_ENTITY_TYPES,
  isSearchEntityType,
  type InvoiceForm,
  type SearchEntityType,
} from "./shape";
import { typedWords, wordParts, type WordParts } from "./words";

/**
 * FINDING THINGS (DATA_MODEL.md §6.19).
 *
 * Seven kinds are fed into `search_index` by triggers; an invoice, a contract, an
 * agreement and an asset are read from their own tables as they stand (slice 154).
 * One statement asks both, and every rule below is one that was found the hard way
 * rather than a preference.
 *
 * TWO WAYS TO BE FOUND. By PART OF A WORD, in what a thing is CALLED: its title, its
 * number or key, its client, its address (`words.ts` says which parts). And by WHOLE
 * WORDS in all their forms, in that and in the text it HOLDS: a description, or a
 * comment, which is nothing but text and is found this way alone. What is called so
 * stands above what only holds the word, and what begins with what was typed above
 * everything (the `tier` below).
 *
 * IT IS RAW SQL, AND IT MUST BE. `search_index` is deliberately not a Prisma model
 * (prisma/schema.prisma records the counter-decision), and it could not usefully be
 * one: the driver adapter has no mapping for `tsvector` (OID 3614) or `regconfig`
 * (3734), so `SELECT *` from this table is a RUNTIME ERROR. Every read names its
 * columns, and neither of those two is ever among them.
 *
 * MEMBER SCOPE IS APPLIED BY HAND, and that is the sharp edge. RLS on these tables
 * carries tenant isolation and the contact's gate and NOTHING ELSE — there is no
 * `member_client` term in any policy — so a bare tenant-scoped read returns every
 * client's rows. `scopeWhere` cannot help here (it returns a Prisma `where`), so each
 * kind's scope is composed into the SQL from `resolveScope`, by the rule of the page
 * that lists it. AUTHZ.md §4 says plainly that only a dbtest guards that.
 *
 * SCOPE IS NOT A PERMISSION, AND SEARCH NEEDS BOTH. Assignments and roles are
 * independent axes (AUTHZ.md §4, "Permission ∧ scope"): a member with one client and a
 * role that holds nothing but `invoice:view` can open no board, no client and no
 * document, and an unguarded search would still have handed them every task's title and
 * the first 140 characters of every internal COMMENT on that client. So each kind is
 * gated by what the page that opens it asks, on all four gates: a module the tenant
 * switched OFF keeps being fed by the triggers, and must not be searchable through the
 * back door its list pages close.
 *
 * Both are TERMS IN THE SQL, never a filter over the rows afterwards: a post-filter
 * lets forbidden rows occupy a kind's few places, so a permitted row could be pushed out
 * of the answer by one the member may not see.
 *
 * THE LANGUAGE COMES FROM THE ROW, never from a literal. `lang` is a per-row `regconfig`
 * stamped at feed time from the tenant's locale. A locale change restamps the tenant's
 * rows (search/rebuild.ts), but a row fed concurrently with it keeps the config it was
 * stemmed in, and matching per row keeps it findable in that language rather than none.
 *
 * LOGINS ARE BEHIND THE VAULT'S DOOR (slice 97; founder decisions C52 (a), C65). A
 * `CREDENTIAL_ITEM` row holds a login's name, username, web address and tags — the
 * vault's LIST, which sits behind a fresh second factor — so the kind is not gated by a
 * permission here but by the vault itself (`vaultSearchGate`). A member who could open
 * the vault but has not is told so on every search (`vault.state === "locked"`), whether
 * or not a login matches; one whose vault is open gets the window's end
 * (`vault.locksAt`), so a page showing a login locks itself when the vault does.
 */

export type SearchCtx = { readonly tenantId: string; readonly actor: MemberActor };

/**
 * What the page that OPENS each kind asks for, and therefore what finding it asks for:
 * the permission, and through it the module flag, the entitlement and the tenant's
 * preference behind it. Search is a lens over what a member may already open; it must
 * never be a way round the page that opens it.
 *
 * A TASK opens in its project, which asks for the project too, and a COMMENT is its
 * task's conversation: there is no `comment:view`. An AGREEMENT and an ASSET open on
 * their client's card, which asks for the client too. Without the second code the hit
 * would open a page that is not there. A FILE opens on the list of all files at least,
 * and names its client or its project to whoever may open those (`liveRows`).
 *
 * `CREDENTIAL_ITEM` is not here, deliberately: its gate is the vault's door, of which
 * `credential:view` is only the first half (see the header).
 */
export const CODES_BY_TYPE: Readonly<Record<Exclude<SearchEntityType, "CREDENTIAL_ITEM">, readonly string[]>> = {
  CLIENT: ["client:view"],
  PROJECT: ["project:view"],
  CONTACT: ["client:view"],
  WORK_ITEM: ["work_item:view", "project:view"],
  DOCUMENT: ["document:view"],
  INVOICE: ["invoice:view"],
  CONTRACT: ["contract:view"],
  AGREEMENT: ["service:view", "client:view"],
  ASSET: ["asset:view", "client:view"],
  COMMENT: ["work_item:view", "project:view"],
};

export type SearchHit = {
  readonly entityType: SearchEntityType;
  readonly entityId: string;
  /** What it is called. An invoice has only a number, or none yet: see `form`. */
  readonly title: string;
  /** What an invoice IS, for the surface to say before its number; null for all else. */
  readonly form: InvoiceForm | null;
  /** Where it belongs: a task's key, a file's project or client, anybody's client. */
  readonly subtitle: string | null;
  readonly stateCategory: string | null;
  readonly updatedAt: Date;
  /**
   * Where the row goes, from the LIVE source and never from the index: a task's
   * address needs its project's KEY and its number, and the index has them only
   * baked into a label. Parsing an address back out of a label is how a rename
   * silently breaks every link.
   */
  readonly href: string;
};

export type SearchOutcome =
  | {
      readonly kind: "results";
      readonly hits: readonly SearchHit[];
      /** The kinds there is more of than is here. */
      readonly more: readonly SearchEntityType[];
      /**
       * The vault's verdict, asked BEFORE the query and never from its answer (C65
       * (a)): `open` — logins were searched, and the window closes at `locksAt`, when
       * a surface showing one must lock itself; `locked` — the member could open the
       * vault but has not, so logins were not searched and they are told so on EVERY
       * search, whatever the query; `closed` — logins are never mentioned.
       */
      readonly vault: VaultSearchGate;
    }
  | { readonly kind: "empty-query" }
  /** More searches in a minute than a person makes: not looked, and it must not read as "nothing matched". */
  | { readonly kind: "too-many" };

/** `only`: one kind alone, and more of it. */
export async function search(
  ctx: SearchCtx,
  raw: string,
  { only = null }: { readonly only?: SearchEntityType | null } = {},
): Promise<SearchOutcome> {
  // Control characters are stripped before anything else: a NUL byte
  // reaches the driver as an untyped error rather than an outcome this
  // function can describe, and no control character can be part of a
  // word anyone is searching for.
  const typed = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_QUERY_CHARS);
  // One "å" for both ways to write it: what is found is found in letters.
  const q = typedWords(normalized(typed, "NFC"));
  if (q.length === 0) return { kind: "empty-query" };
  // What this protects is THIS copy of the server, which has few connections to the
  // database: so each copy counts for itself, and nothing is asked over the network at
  // every letter.
  if (!allowLocal("search.query", `${ctx.tenantId}:${ctx.actor.memberId}`)) return { kind: "too-many" };

  return withTenant(ctx.tenantId, { type: "member", id: ctx.actor.memberId }, async (tx) => {
    // THE QUERY AS EACH LANGUAGE READS IT, and how many words it then holds that say
    // something. Asked of the DATABASE, since stop words are the configuration's
    // business: "the" and "och" parse to an empty tsquery, which matches nothing, and
    // "nothing matched" for that would be worse than saying that the query was too vague.
    //
    // OVER THE CONFIGS THIS TENANT ACTUALLY HOLDS, and no others: the match uses each
    // ROW's `lang`, and asking only today's config would call a term a stop word for
    // exactly the rows still findable through the other one. Asking every config there
    // is IS NOT EQUIVALENT, and a dbtest caught it: "och" is a Swedish stop word and an
    // ordinary English word. `search_lang` is the one the four kinds are read in that
    // have no row in the index, and a tenant with nothing in it yet.
    const asked = await tx.$queryRaw<Asked[]>`
      SELECT l.lang::text AS lang, t.tsq::text AS tsq, numnode(t.tsq) AS lexemes,
             replace(lower(unaccent(${q})), '_', ' ') AS plain
        FROM (SELECT lang FROM search_index WHERE tenant_id = ${ctx.tenantId}
              UNION
              SELECT search_lang(${ctx.tenantId})) l
        CROSS JOIN LATERAL (SELECT websearch_to_tsquery(l.lang, ${q}) AS tsq) t`;
    const plain = asked[0]?.plain ?? "";
    const onlyCommon = asked.every((a) => a.lexemes === 0);
    const parts = wordParts(q, plain, onlyCommon);
    if (onlyCommon && parts.found.length === 0) return { kind: "empty-query" } as const;

    const { allowed, opens } = await allowedTypes(tx, ctx, only);
    // After the others, in sequence on this one connection. Not asked while another
    // kind alone is searched: logins are then not what is missing.
    const vault: VaultSearchGate =
      only === null || only === "CREDENTIAL_ITEM" ? await vaultSearchGate(tx, ctx) : { state: "closed" };
    const types: SearchEntityType[] = vault.state === "open" ? [...allowed, "CREDENTIAL_ITEM"] : allowed;
    const { hits, more } =
      types.length === 0
        ? NOTHING
        : await runSearch(tx, ctx, { asked, plain, ...parts }, types, opens, only === null ? PER_TYPE_LIMIT : ONE_KIND_LIMIT);
    // "och" has found nothing that begins with it: it still needs a word to go on.
    if (onlyCommon && hits.length === 0) return { kind: "empty-query" } as const;
    return { kind: "results", hits, more, vault } as const;
  });
}

/** The query as one language reads it: a `tsquery` in letters, for the statement to take back. */
type Asked = { readonly lang: string; readonly tsq: string; readonly lexemes: number; readonly plain: string };

type Found = { readonly hits: readonly SearchHit[]; readonly more: readonly SearchEntityType[] };
const NOTHING: Found = { hits: [], more: [] };

/** Whose pages a file's place names: its client's and its project's. */
const PLACE_CODES = ["client:view", "project:view"] as const;

/**
 * The kinds this member may read, and the codes they hold of those that were asked.
 * Losing a kind narrows the answer and does not empty it.
 */
async function allowedTypes(
  tx: TenantDb,
  ctx: SearchCtx,
  only: SearchEntityType | null,
): Promise<{ allowed: SearchEntityType[]; opens: ReadonlySet<string> }> {
  const kinds = SEARCH_ENTITY_TYPES.filter(
    (t): t is Exclude<SearchEntityType, "CREDENTIAL_ITEM"> => t !== "CREDENTIAL_ITEM" && (only === null || t === only),
  );
  const opens = await accessibleCodes(tx, ctx.tenantId, ctx.actor, [
    ...new Set([...kinds.flatMap((t) => CODES_BY_TYPE[t]), ...(kinds.includes("DOCUMENT") ? PLACE_CODES : [])]),
  ]);
  return { allowed: kinds.filter((t) => CODES_BY_TYPE[t].every((code) => opens.has(code))), opens };
}

/** A row that matched, before the hydrate has confirmed that its source is still there. */
type Row = {
  entity_type: string;
  entity_id: string;
  title: string;
  /** Only on the four kinds read from their own tables: their client, and an invoice's form. */
  client_id: string | null;
  place: string | null;
  form: InvoiceForm | null;
  state_category: string | null;
  updated_at: Date;
  /** Its number within its kind, best first. */
  nth: number;
};

async function runSearch(
  tx: TenantDb,
  ctx: SearchCtx,
  query: { readonly asked: readonly Asked[]; readonly plain: string } & WordParts,
  types: readonly SearchEntityType[],
  opens: ReadonlySet<string>,
  limit: number,
): Promise<Found> {
  const scope = await resolveScope(tx, ctx.actor);

  // Deny-default: a member with no assignments and no `client:view_all`
  // matches nothing, and says so without a query.
  if (!scope.all && scope.directClientIds.length === 0 && scope.projectIds.length === 0) return NOTHING;

  // `$queryRaw` with tagged-template parameters throughout — never string
  // interpolation. The id lists go in as ARRAYS compared with
  // `= ANY($n::text[])`, one parameter each rather than an expanded IN-list, and
  // the explicit cast is what lets an EMPTY array be passed safely.
  const unscoped = scope.all;
  const clientIds = unscoped ? [] : [...scope.directClientIds];
  const projectIds = unscoped ? [] : [...scope.projectIds];
  // LIFTED ids are for the CLIENT and CONTACT rows ONLY, and that
  // narrowness is the whole point. A member on project P1 of Acme may
  // open Acme's card — name and contacts — but must not see Acme's
  // OTHER projects (AUTHZ.md §4: "the lifted client ids are
  // deliberately absent, which is precisely what keeps P2 invisible to
  // a P1-only member"). Putting them in the general client term would
  // be the actual security bug; leaving them out entirely made search
  // disagree with `/clients`, where the same member can see that card.
  const liftedIds = unscoped ? [] : [...scope.liftedClientIds];
  const kinds = [...types];
  const order = [...SEARCH_ENTITY_TYPES];
  // None when the query is written in the search's own signs (`words.ts`): `~ ALL` of
  // an empty list is TRUE of every row, so the two are never used without this.
  const byParts = query.found.length > 0;
  const begins = [...query.begins];
  const found = [...query.found];
  const langs = query.asked.map((a) => a.lang);
  const tsqs = query.asked.map((a) => a.tsq);

  const rows = await tx.$queryRaw<Row[]>`
    -- The query as each language reads it, parsed already: built per row it was a
    -- parse and two dictionaries for every row the workspace has.
    WITH asked AS (
      SELECT * FROM unnest(${langs}::regconfig[], ${tsqs}::tsquery[]) AS a (lang, tsq)
    ),
    -- The four that are read as they stand, each by the scope of its own list.
    live AS (
      -- An invoice has a number and no name, so the word for what it is counts as its
      -- name does: "faktura 1024" is what a person types.
      SELECT 'INVOICE' AS entity_type, i.id AS entity_id, coalesce(i.display_number, '') AS title,
             concat_ws(' ', CASE i.kind WHEN 'CREDIT_NOTE' THEN 'credit note kreditfaktura' ELSE 'invoice faktura' END,
                       c.name, i.buyer_reference) AS also,
             i.client_id, c.name AS place,
             CASE WHEN i.kind = 'CREDIT_NOTE' AND i.status = 'DRAFT' THEN 'creditDraft'
                  WHEN i.kind = 'CREDIT_NOTE' THEN 'creditNote'
                  WHEN i.status = 'DRAFT' THEN 'draft'
                  ELSE 'invoice' END AS form,
             i.created_at AS updated_at
        FROM invoice i
        JOIN client c ON c.tenant_id = i.tenant_id AND c.id = i.client_id
       WHERE 'INVOICE' = ANY(${kinds}::text[])
         AND i.tenant_id = ${ctx.tenantId}
         AND (${unscoped} OR i.client_id = ANY(${clientIds}::text[]))
      UNION ALL
      SELECT 'CONTRACT', k.id, k.title, c.name, k.client_id, c.name, NULL, k.updated_at
        FROM contract k
        JOIN client c ON c.tenant_id = k.tenant_id AND c.id = k.client_id
       WHERE 'CONTRACT' = ANY(${kinds}::text[])
         AND k.tenant_id = ${ctx.tenantId}
         AND (${unscoped} OR k.client_id = ANY(${clientIds}::text[]))
      UNION ALL
      -- By a DIRECT assignment, a project's too: they stand on the client's Agreements tab,
      -- and that is not drawn for whoever comes through the project alone.
      SELECT 'AGREEMENT', s.id, s.name, concat_ws(' ', c.name, p.key), s.client_id, c.name, NULL, s.updated_at
        FROM service s
        JOIN client c ON c.tenant_id = s.tenant_id AND c.id = s.client_id
        LEFT JOIN project p ON p.tenant_id = s.tenant_id AND p.id = s.project_id
       WHERE 'AGREEMENT' = ANY(${kinds}::text[])
         AND s.tenant_id = ${ctx.tenantId}
         AND (${unscoped} OR s.client_id = ANY(${clientIds}::text[]))
      UNION ALL
      -- By the vault's anchor rule (modules/vault/scope.ts): a project's through the
      -- project, the client's own through a DIRECT assignment only.
      SELECT 'ASSET', a.id, a.name,
             concat_ws(' ', a.identifier, a.provider, a.url, array_to_string(a.tags, ' '), c.name),
             a.client_id, c.name, NULL, a.updated_at
        FROM client_asset a
        JOIN client c ON c.tenant_id = a.tenant_id AND c.id = a.client_id
       WHERE 'ASSET' = ANY(${kinds}::text[])
         AND a.tenant_id = ${ctx.tenantId}
         AND (${unscoped}
              OR (a.project_id IS NOT NULL AND a.project_id = ANY(${projectIds}::text[]))
              OR (a.project_id IS NULL AND a.client_id = ANY(${clientIds}::text[])))
    ),
    source AS (
      SELECT si.entity_type, si.entity_id, si.title,
             concat_ws(' ', si.subtitle, si.meta_text) AS also,
             NULL::text AS client_id, NULL::text AS place, NULL::text AS form,
             si.state_category::text AS state_category, si.updated_at, si.lang, si.search
        FROM search_index si
       WHERE si.tenant_id = ${ctx.tenantId}
         -- The permission gate, as a TERM: a forbidden row must not
         -- occupy a cap slot that a permitted one would have taken.
         AND si.entity_type = ANY(${kinds}::text[])
         -- Never a document the Files pages never list (slice 136b): a
         -- workspace EXPORT (Settings → Export's, tenant:export) or a client
         -- REPORT (the Reports tab's, report:view). A TERM, by the same rule.
         AND NOT (si.entity_type = 'DOCUMENT' AND EXISTS (
           SELECT 1 FROM document d
            WHERE d.tenant_id = si.tenant_id AND d.id = si.entity_id AND d.kind IN ('EXPORT', 'REPORT')))
         AND ((si.entity_type <> 'CREDENTIAL_ITEM' AND (
           ${unscoped}
           OR si.client_id = ANY(${clientIds}::text[])
           OR si.project_id = ANY(${projectIds}::text[])
           -- The client CARD, and only it, through the lifted ids.
           OR (si.entity_type IN ('CLIENT', 'CONTACT')
               AND si.client_id = ANY(${liftedIds}::text[]))
           -- Tenant-wide rows belong to no client and no project, so no
           -- scope term can reach them. They are visible to every member
           -- who holds the kind's permission, which is what listDocuments
           -- already does for a tenant-internal file.
           OR (si.client_id IS NULL AND si.project_id IS NULL)
         ))
         -- A LOGIN by the vault's own anchor rule (scope.ts, C49) and no
         -- other term: a project's login through the project axis, a
         -- client's own login through a DIRECT assignment only, and our
         -- own logins — no client, no project — to a tenant-wide scope
         -- only. The general term above would have shown our own logins
         -- to every member who may open the vault.
         OR (si.entity_type = 'CREDENTIAL_ITEM' AND (
           ${unscoped}
           OR (si.project_id IS NOT NULL AND si.project_id = ANY(${projectIds}::text[]))
           OR (si.project_id IS NULL AND si.client_id = ANY(${clientIds}::text[]))
         )))
      UNION ALL
      SELECT l.entity_type, l.entity_id, l.title, l.also, l.client_id, l.place, l.form,
             NULL::text, l.updated_at, own.lang,
             setweight(to_tsvector(own.lang, l.title), 'A') || setweight(to_tsvector(own.lang, l.also), 'B')
        FROM live l
        CROSS JOIN (SELECT search_lang(${ctx.tenantId}) AS lang OFFSET 0) own
    ),
    matched AS (
      SELECT s.*, a.tsq
        FROM source s
        JOIN asked a ON a.lang = s.lang
       WHERE s.search @@ a.tsq
          -- What it is called, as the typed text is written: without accents, in small
          -- letters, and an underscore as a space, or "v2" would begin no word of
          -- "logo_v2.png". This is worked out for every row there is, and is half of what
          -- a search costs: nothing else belongs here.
          OR (${byParts} AND s.entity_type <> 'COMMENT'
              AND replace(lower(unaccent(left(concat_ws(' ', s.title, s.also), 2000))), '_', ' ') ~ ALL(${found}::text[]))
    ),
    placed AS (
      SELECT m.entity_type, m.entity_id, m.title, m.client_id, m.place, m.form, m.state_category, m.updated_at,
             ts_rank_cd(m.search, m.tsq) AS rank,
             -- HOW it is called so, best first: its name begins with what was typed; every
             -- typed word begins a word of its name; …or of its number, key, client or
             -- address; it is in there somewhere, or in another form of the word; and
             -- last, only the text it holds has it.
             CASE
               WHEN m.entity_type = 'COMMENT' THEN 0
               WHEN ${byParts} AND starts_with(c.title, ${query.plain}) THEN 4
               WHEN ${byParts} AND c.title ~ ALL(${begins}::text[]) THEN 3
               WHEN ${byParts} AND c.names ~ ALL(${begins}::text[]) THEN 2
               WHEN (${byParts} AND c.names ~ ALL(${found}::text[])) OR ts_filter(m.search, '{a,b}') @@ m.tsq THEN 1
               ELSE 0
             END AS tier
        FROM matched m
        -- OFFSET 0 keeps the two from being worked out again at each of their uses.
        CROSS JOIN LATERAL (
          SELECT replace(lower(unaccent(left(m.title, 500))), '_', ' ') AS title,
                 replace(lower(unaccent(left(concat_ws(' ', m.title, m.also), 2000))), '_', ' ') AS names
          OFFSET 0
        ) c
    ),
    numbered AS (
      SELECT p.*, row_number() OVER (
               PARTITION BY p.entity_type
               ORDER BY p.tier DESC, p.rank DESC, p.updated_at DESC, p.entity_id DESC
             )::int AS nth
        FROM placed p
    )
    SELECT entity_type, entity_id, title, client_id, place, form, state_category, updated_at, nth
      FROM numbered
     WHERE nth <= ${limit + 1}
     ORDER BY tier DESC, array_position(${order}::text[], entity_type), nth`;

  const more: SearchEntityType[] = [];
  const kept: (Row & { entity_type: SearchEntityType })[] = [];
  for (const row of rows) {
    // The gate already ran in SQL; this is the TYPE narrower, not the gate.
    if (!isSearchEntityType(row.entity_type)) continue;
    if (row.nth > limit) more.push(row.entity_type);
    else kept.push({ ...row, entity_type: row.entity_type });
  }
  const live = await liveRows(tx, ctx, kept, opens);
  const hits = kept.flatMap((row): SearchHit[] => {
    // A row whose source does not resolve is DROPPED: a result that cannot be
    // opened is worse than one never seen.
    const source = live.get(`${row.entity_type}:${row.entity_id}`);
    if (!source) return [];
    return [
      {
        entityType: row.entity_type,
        entityId: row.entity_id,
        title: row.title,
        form: row.form,
        subtitle: source.subtitle,
        stateCategory: row.state_category,
        updatedAt: row.updated_at,
        href: source.href,
      },
    ];
  });
  return { hits, more };
}

/** What the LIVE row says of a hit: where it opens, and the line under its name. */
type Live = { readonly href: string; readonly subtitle: string | null };

/**
 * THE SECOND BELT (§6.19: "hydrated by id under the caller's principal,
 * so a stale index row cannot leak a since-hidden fact").
 *
 * `search_index` is fed by AFTER triggers, so it is normally exact — but
 * "normally" is not a safety property, and this product has already shipped
 * one trigger that missed a soft delete for three weeks. The index has no
 * foreign keys either, so nothing removes a row whose source vanishes by a
 * path the feed does not see. Repairing the index from here would make a
 * search a write, so a dead row is only left out.
 *
 * Every address is a same-origin absolute path built from ids and keys, never
 * from user text, so no result can become an off-site link. Read per kind,
 * never per row, and only for the kinds that are there; one read after the
 * other, never a `Promise.all` on this one transaction (AGENTS.md).
 */
async function liveRows(
  tx: TenantDb,
  ctx: SearchCtx,
  rows: readonly (Row & { entity_type: SearchEntityType })[],
  opens: ReadonlySet<string>,
): Promise<ReadonlyMap<string, Live>> {
  const { tenantId } = ctx;
  const live = new Map<string, Live>();
  const put = (type: SearchEntityType, id: string, source: Live) => live.set(`${type}:${id}`, source);
  const idsOf = (type: SearchEntityType) => rows.filter((r) => r.entity_type === type).map((r) => r.entity_id);

  // A comment is found through the task it is written on, and lives as long as that does.
  // One on a FILE has no address yet and is left out here, though the SQL has let it take
  // a place: whoever gives it an address reads the file beside this.
  const commentIds = idsOf("COMMENT");
  const comments = commentIds.length
    ? await tx.comment.findMany({
        where: { tenantId, id: { in: commentIds }, subjectType: "WORK_ITEM", deletedAt: null },
        select: { id: true, subjectId: true },
      })
    : [];
  const taskIds = [...new Set([...idsOf("WORK_ITEM"), ...comments.map((c) => c.subjectId)])];
  const tasks = taskIds.length
    ? await tx.workItem.findMany({
        where: { tenantId, id: { in: taskIds }, deletedAt: null },
        select: { id: true, number: true, archivedAt: true, project: { select: { key: true } } },
      })
    : [];
  for (const { id, number, archivedAt, project } of tasks) {
    const name = `${project.key}-${number}`;
    // Archived rows STAY in the index by design, and the list hides them unless asked:
    // without this the row opens a page with no task on it and no explanation.
    put("WORK_ITEM", id, { href: `/projects/${project.key}/backlog?item=${name}${archivedAt ? "&archived=1" : ""}`, subtitle: name });
  }
  for (const { id, subjectId } of comments) {
    const task = live.get(`WORK_ITEM:${subjectId}`);
    if (task) put("COMMENT", id, task);
  }

  const documentIds = idsOf("DOCUMENT");
  const documents = documentIds.length
    ? await tx.document.findMany({
        // The belt under the query's own term (slice 136b): never an EXPORT, never a
        // REPORT — either would link to a Files page that does not show it.
        where: { tenantId, id: { in: documentIds }, deletedAt: null, kind: { notIn: ["EXPORT", "REPORT"] } },
        select: { id: true, clientId: true, client: { select: { name: true } }, project: { select: { key: true } } },
      })
    : [];
  // Its place is named to whoever may open the page it stands on, as the Files list does it
  // (slice 153); to the others it is a file on that list, which is open to them.
  for (const { id, clientId, client, project } of documents) {
    if (project && opens.has("project:view")) put("DOCUMENT", id, { href: `/projects/${project.key}/files`, subtitle: project.key });
    else if (!project && client && opens.has("client:view")) put("DOCUMENT", id, { href: `/clients/${clientId}/files`, subtitle: client.name });
    else put("DOCUMENT", id, { href: "/files", subtitle: null });
  }

  // No soft delete on the next three: a hard delete fires the feed.
  const projectIds = idsOf("PROJECT");
  const projects = projectIds.length
    ? await tx.project.findMany({ where: { tenantId, id: { in: projectIds } }, select: { id: true, key: true } })
    : [];
  for (const { id, key } of projects) put("PROJECT", id, { href: `/projects/${key}`, subtitle: key });
  for (const id of idsOf("CLIENT")) put("CLIENT", id, { href: `/clients/${id}`, subtitle: null });
  const contactIds = idsOf("CONTACT");
  const contacts = contactIds.length
    ? await tx.contact.findMany({
        where: { tenantId, id: { in: contactIds } },
        select: { id: true, clientId: true, client: { select: { name: true } } },
      })
    : [];
  for (const { id, clientId, client } of contacts) put("CONTACT", id, { href: `/clients/${clientId}/contacts`, subtitle: client.name });

  // LOGINS, through the vault (`liveLoginHits`): the live row, the member's reach by ITS
  // anchor — the index's copy of it is not trusted for a login — and the vault's door
  // asked again, so a window that closed since the gate was asked drops them.
  const loginIds = idsOf("CREDENTIAL_ITEM");
  if (loginIds.length) {
    for (const [id, login] of await liveLoginHits(tx, ctx, loginIds)) put("CREDENTIAL_ITEM", id, { href: login.href, subtitle: login.place });
  }

  // The four that were read as they stand need no second look.
  for (const { entity_type: type, entity_id: id, client_id: clientId, place } of rows) {
    if (type === "INVOICE") put(type, id, { href: `/invoices/${id}`, subtitle: place });
    else if (type === "CONTRACT") put(type, id, { href: `/contracts/${id}`, subtitle: place });
    else if (type === "AGREEMENT") put(type, id, { href: `/clients/${clientId}/agreements#agreement-${id}`, subtitle: place });
    else if (type === "ASSET") put(type, id, { href: `/clients/${clientId}/assets#asset-${id}`, subtitle: place });
  }
  return live;
}

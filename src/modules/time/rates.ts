import { randomUUID } from "node:crypto";

import { record } from "@/audit/record";
import { assertInScope, requireRecentMfa, scopeWhere } from "@/authz/authorize";
import { decryptFieldV2, encryptFieldV2 } from "@/crypto/field-encryption";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { amountText } from "@/lib/amount";
import { dateColumn, isoDateOf } from "@/lib/duration";
import { fail } from "@/lib/domain-error";
import { retryOnDeadlock } from "@/lib/retry";
import { addDays } from "@/lib/week";

import { guarded, idsOnly, lockRates, principalOf, type TimeCtx } from "./ctx";
import { recomputeTouched, type SummaryTouch } from "./summary";

/**
 * Rates (DATA_MODEL.md §6.15 "Rate resolution", plan §3.3, D4):
 *  - RateCard rows are IMMUTABLE (trigger): a change = end the one that is
 *    there and add another. An end may be moved earlier, never later
 *    (slice 158): a rate loses days and never gains any;
 *  - resolution happens at entry WRITE, never at read, and the entry
 *    stores a plaintext BILL snapshot + the card ids (cost = id only).
 *    A write that changes neither the work nor its day keeps what the
 *    hour has (`updateEntry`): only `giveToLogged` below looks it up again;
 *  - BILL tiers: SERVICE (iff the entry carries an agreement — an
 *    explicit pick outranks ambient defaults) → PROJECT_MEMBER → PROJECT
 *    → MEMBER → TENANT; COST: MEMBER → TENANT, never per agreement;
 *  - the COST amount is v2-encrypted with AAD tenant:rate_card:<id>:amount,
 *    omitted from every read by src/db/client.ts, and decrypted only
 *    here behind rate:view_cost ✦ + a fresh factor, audited.
 */

export type RateKind = "BILL" | "COST";
export type RateScope = "TENANT" | "MEMBER" | "PROJECT" | "PROJECT_MEMBER" | "SERVICE";
export type RateSource = "SERVICE" | "PROJECT_MEMBER" | "PROJECT" | "MEMBER" | "TENANT" | "MANUAL" | "NONE";

export type RateSnapshot = {
  billRate: string | null;
  currency: string | null;
  rateSource: RateSource;
  billRateCardId: string | null;
  costRateCardId: string | null;
};

export const COST_REVEAL_WINDOW_MINUTES = 10;

const normalizeAmount = (raw: string): string =>
  amountText(raw) ?? fail("INVALID_INPUT", "amount must be a non-negative number with at most two decimals");
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = (raw: string): string => {
  if (!DATE_RE.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) fail("INVALID_INPUT", "date");
  return raw;
};

type Candidate = {
  id: string;
  kind: RateKind;
  scope: RateScope;
  memberId: string | null;
  projectId: string | null;
  serviceId: string | null;
  amount: { toString(): string } | null;
  currency: string;
};

const candidateSelect = {
  id: true,
  kind: true,
  scope: true,
  memberId: true,
  projectId: true,
  serviceId: true,
  amount: true,
  currency: true,
} as const;

type DatedCandidate = Candidate & { effectiveFrom: Date; effectiveTo: Date | null };

/**
 * The tier walk over cards already filtered to the entry's local date —
 * pure, so a reprice can run it in memory over the tenant's cards once
 * instead of one findMany per entry. SERVICE → PROJECT_MEMBER → PROJECT →
 * MEMBER → TENANT for BILL; MEMBER → TENANT for COST (plan §3.3).
 */
export function pickSnapshot(
  cards: readonly Candidate[],
  args: { memberId: string; projectId: string | null; serviceId: string | null; billable: boolean },
): RateSnapshot {
  const pick = (kind: RateKind, scope: RateScope, match: (c: Candidate) => boolean) =>
    cards.find((c) => c.kind === kind && c.scope === scope && match(c)) ?? null;

  const cost =
    pick("COST", "MEMBER", (c) => c.memberId === args.memberId) ?? pick("COST", "TENANT", () => true);

  if (!args.billable || args.projectId === null) {
    return { billRate: null, currency: null, rateSource: "NONE", billRateCardId: null, costRateCardId: cost?.id ?? null };
  }
  const tiers: [RateSource, Candidate | null][] = [
    ["SERVICE", args.serviceId ? pick("BILL", "SERVICE", (c) => c.serviceId === args.serviceId) : null],
    ["PROJECT_MEMBER", pick("BILL", "PROJECT_MEMBER", (c) => c.projectId === args.projectId && c.memberId === args.memberId)],
    ["PROJECT", pick("BILL", "PROJECT", (c) => c.projectId === args.projectId)],
    ["MEMBER", pick("BILL", "MEMBER", (c) => c.memberId === args.memberId)],
    ["TENANT", pick("BILL", "TENANT", () => true)],
  ];
  const hit = tiers.find(([, c]) => c !== null);
  if (!hit || !hit[1]) {
    return { billRate: null, currency: null, rateSource: "NONE", billRateCardId: null, costRateCardId: cost?.id ?? null };
  }
  const [source, card] = hit;
  return {
    billRate: card.amount?.toString() ?? null,
    currency: card.currency,
    rateSource: source,
    billRateCardId: card.id,
    costRateCardId: cost?.id ?? null,
  };
}

/**
 * Resolve the snapshot for one entry write. `localDate` is the entry's
 * local start date (rates are dated by the day the work happened).
 */
export async function resolveRateSnapshot(
  tx: TenantDb,
  args: {
    tenantId: string;
    memberId: string;
    projectId: string | null;
    serviceId: string | null;
    localDate: Date;
    billable: boolean;
  },
): Promise<RateSnapshot> {
  const cards: Candidate[] = await tx.rateCard.findMany({
    where: {
      tenantId: args.tenantId,
      effectiveFrom: { lte: args.localDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: args.localDate } }],
    },
    select: candidateSelect,
  });
  return pickSnapshot(cards, args);
}

export type RateCardView = {
  id: string;
  kind: RateKind;
  scope: RateScope;
  memberId: string | null;
  projectId: string | null;
  serviceId: string | null;
  /** BILL: the plaintext amount. COST: null until revealCostRates(). */
  amount: string | null;
  currency: string;
  effectiveFrom: string;
  /** The first day it no longer applies; null = no end. */
  effectiveTo: string | null;
  /** The last day it applies, as people say it. Before `effectiveFrom` for one that applies to no day. */
  lastDay: string | null;
  createdAt: Date;
};

const toView = (c: {
  id: string;
  kind: RateKind;
  scope: RateScope;
  memberId: string | null;
  projectId: string | null;
  serviceId: string | null;
  amount: { toString(): string } | null;
  currency: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  createdAt: Date;
}): RateCardView => ({
  id: c.id,
  kind: c.kind,
  scope: c.scope,
  memberId: c.memberId,
  projectId: c.projectId,
  serviceId: c.serviceId,
  amount: c.kind === "BILL" ? (c.amount?.toString() ?? null) : null,
  currency: c.currency,
  effectiveFrom: isoDateOf(c.effectiveFrom),
  effectiveTo: c.effectiveTo ? isoDateOf(c.effectiveTo) : null,
  lastDay: c.effectiveTo ? addDays(isoDateOf(c.effectiveTo), -1) : null,
  createdAt: c.createdAt,
});

const viewSelect = {
  id: true,
  kind: true,
  scope: true,
  memberId: true,
  projectId: true,
  serviceId: true,
  amount: true,
  currency: true,
  effectiveFrom: true,
  effectiveTo: true,
  createdAt: true,
} as const;

/** Scope axes a card must carry for its scope (the CHECK is the floor). */
function axesFor(
  scope: RateScope,
  input: { memberId?: string | null; projectId?: string | null; serviceId?: string | null },
): { memberId: string | null; projectId: string | null; serviceId: string | null } {
  const m = input.memberId ?? null;
  const p = input.projectId ?? null;
  const s = input.serviceId ?? null;
  const need = (cond: boolean, what: string) => {
    if (!cond) fail("INVALID_INPUT", `rate card scope ${scope}: ${what}`);
  };
  switch (scope) {
    case "TENANT":
      need(!m && !p && !s, "no member/project/service");
      return { memberId: null, projectId: null, serviceId: null };
    case "MEMBER":
      need(!!m && !p && !s, "member only");
      return { memberId: m, projectId: null, serviceId: null };
    case "PROJECT":
      need(!m && !!p && !s, "project only");
      return { memberId: null, projectId: p, serviceId: null };
    case "PROJECT_MEMBER":
      need(!!m && !!p && !s, "member + project");
      return { memberId: m, projectId: p, serviceId: null };
    case "SERVICE":
      need(!m && !p && !!s, "service only");
      return { memberId: null, projectId: null, serviceId: s };
  }
}

/**
 * Refuses an axis outside the tenant or the member's reach, and answers with
 * what the ones it let through are CALLED — "Anna · WEB · Website", or null for
 * the workspace default — so the sentence that confirms a new card can say
 * whose rate it is.
 */
async function assertCardScope(
  tx: TenantDb,
  ctx: TimeCtx,
  axes: { memberId: string | null; projectId: string | null; serviceId: string | null },
): Promise<string | null> {
  const names: string[] = [];
  if (axes.projectId) {
    await assertInScope(tx, ctx.actor, { projectId: axes.projectId });
    const project = await tx.project.findFirst({
      where: { tenantId: ctx.tenantId, id: axes.projectId },
      select: { key: true, name: true },
    });
    if (project) names.push(project.key, project.name);
  }
  if (axes.serviceId) {
    const service = await tx.service.findFirst({
      where: { tenantId: ctx.tenantId, id: axes.serviceId },
      select: { name: true, clientId: true, projectId: true },
    });
    if (!service) fail("INVALID_INPUT", "unknown agreement");
    if (service!.projectId) await assertInScope(tx, ctx.actor, { projectId: service!.projectId });
    else await assertInScope(tx, ctx.actor, { clientId: service!.clientId });
    names.push(service!.name);
  }
  if (axes.memberId) {
    const member = await tx.member.findFirst({
      where: { tenantId: ctx.tenantId, id: axes.memberId },
      select: { user: { select: { name: true } } },
    });
    if (!member) fail("INVALID_INPUT", "unknown member");
    names.unshift(member!.user.name);
  }
  return names.length > 0 ? names.join(" · ") : null;
}

async function requireKindAccess(tx: TenantDb, ctx: TimeCtx, kind: RateKind, verb: "manage" | "view") {
  if (kind === "BILL") {
    await requireAccess(tx, ctx.tenantId, ctx.actor, verb === "manage" ? "rate:manage_bill" : "rate:view_bill");
  } else {
    await requireAccess(tx, ctx.tenantId, ctx.actor, verb === "manage" ? "rate:manage_cost" : "rate:view_cost");
    await requireRecentMfa(ctx.actor, COST_REVEAL_WINDOW_MINUTES);
  }
}

/** What became of the hours already logged. */
export type Repriced = {
  /** Hours that have another rate than before. */
  readonly repriced: number;
  /** Locked ones that would have got another, and were left as they were. */
  readonly skippedLocked: number;
  /** The same of those on an invoice or a draft, whose price is the line's and is changed there. */
  readonly onInvoice: number;
  /** The rate is for more than the member reaches: the hours of other clients were not looked at. How many is not said. */
  readonly limited: boolean;
};

/** Rows read at a time, by id: a JS date drops Postgres's microseconds, and a page that ends on one reads it again. */
const PAGE = 5000;

/**
 * GIVES A RATE TO THE LOGGED HOURS IT APPLIES TO, and takes it off those it no
 * longer applies to, which get the one that does. Each hour is looked up again on
 * its own day, and is written only when the answer is another card than it has:
 *  - THE HOURS THE CARD IS FOR, whatever they carry now (slice 158). It used to find
 *    those that already carried it and nothing else, so an hour logged before there was
 *    any rate could not be given one, and a change of price was made in the menu of the
 *    OLD one. Of these only the ones that now get THIS card are written: a new rate for
 *    everyone moves no hour from one rate of its project's to another.
 *  - ONE HALF, the card's own kind: what an hour costs the agency, corrected, changed
 *    what the client pays for it, and the other way round.
 *  - NEVER THE PRICE of an hour billed or marked (slice 110): on an invoice, a draft too,
 *    it is the line's, and how many such hours were left is counted; billed elsewhere or
 *    written off, it is what it was. What such an hour COST is put right: no invoice shows
 *    it, and a wrong one would have stood for good.
 *  - NEVER a rate set by hand (`moveItem` keeps it too), nor a locked hour, which is counted.
 *  - ONLY WHERE THE MEMBER REACHES: `time:reprice` is a scoped code, and a rate for everyone
 *    is for clients they may not. What is for no project is nobody's client.
 *  - UNDER EACH HOUR'S LOCK: read, held, and read again before it is written. A task moved
 *    with its hours meanwhile, or an hour corrected, got the price of where it had been.
 *    One logged in those very seconds keeps what it was logged at.
 */
async function giveToLogged(
  tx: TenantDb,
  ctx: TimeCtx,
  card: {
    id: string;
    kind: RateKind;
    memberId: string | null;
    projectId: string | null;
    serviceId: string | null;
    effectiveFrom: Date;
    effectiveTo: Date | null;
  },
  since: { mode: "FROM_DATE" | "ALL_UNBILLED"; fromDate: string | null },
  page = PAGE,
): Promise<Repriced> {
  const bill = card.kind === "BILL";
  // The tenant's cards ONCE (not one findMany per entry), the tier pick in
  // memory, and one updateMany per distinct result: 5 000 hours are a handful
  // of statements, not ten thousand round trips inside one transaction.
  const cards: DatedCandidate[] = await tx.rateCard.findMany({
    where: { tenantId: ctx.tenantId, kind: card.kind },
    select: { ...candidateSelect, effectiveFrom: true, effectiveTo: true },
  });
  const scope = await scopeWhere(tx, ctx.actor, { clientField: "clientId", projectField: "projectId" });
  // A project's or an agreement's rate is given by somebody who reaches all of its hours (`assertCardScope`).
  const limited = "OR" in scope && card.projectId === null && card.serviceId === null;
  const read = (id: { gt: string } | { in: string[] }, take?: number) =>
    tx.timeEntry.findMany({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        id,
        ...(since.fromDate ? { localDate: { gte: dateColumn(since.fromDate) } } : {}),
        AND: [
          { OR: [{ projectId: null }, { projectId: { not: null }, ...scope }] },
          {
            OR: [
              bill ? { billRateCardId: card.id } : { costRateCardId: card.id },
              {
                localDate: { gte: card.effectiveFrom, ...(card.effectiveTo ? { lt: card.effectiveTo } : {}) },
                ...(card.memberId ? { memberId: card.memberId } : {}),
                ...(card.projectId ? { projectId: card.projectId } : {}),
                ...(card.serviceId ? { serviceId: card.serviceId } : {}),
                // Only billable work has a price, and only a project's is billable (a CHECK).
                ...(bill ? { billable: true } : {}),
              },
            ],
          },
        ],
      },
      select: {
        id: true,
        memberId: true,
        projectId: true,
        serviceId: true,
        localDate: true,
        billable: true,
        lockedReason: true,
        invoiceLineId: true,
        billedExternallyAt: true,
        writtenOffAt: true,
        rateSource: true,
        billRateCardId: true,
        costRateCardId: true,
      },
      orderBy: { id: "asc" },
      ...(take === undefined ? {} : { take }),
    });
  type Hour = Awaited<ReturnType<typeof read>>[number];
  /** The rate this hour is to have instead; null where it has the right one, or the change is not to or from this card. */
  const due = (e: Hour): RateSnapshot | null => {
    if (bill && e.rateSource === "MANUAL") return null;
    const snap = pickSnapshot(
      cards.filter((c) => c.effectiveFrom <= e.localDate && (c.effectiveTo === null || c.effectiveTo > e.localDate)),
      { memberId: e.memberId, projectId: e.projectId, serviceId: e.serviceId, billable: e.billable },
    );
    const [has, gets] = bill ? [e.billRateCardId, snap.billRateCardId] : [e.costRateCardId, snap.costRateCardId];
    return gets === has || (has !== card.id && gets !== card.id) ? null : snap;
  };
  let repriced = 0;
  let skippedLocked = 0;
  let onInvoice = 0;
  /** Left as it is, and counted where somebody should hear of it. */
  const left = (e: Hour): boolean => {
    if (e.lockedReason !== null) skippedLocked += 1;
    else if (bill && e.invoiceLineId !== null) onInvoice += 1;
    else return bill && (e.billedExternallyAt !== null || e.writtenOffAt !== null);
    return true;
  };
  const touches: SummaryTouch[] = [];
  for (let after = ""; ; ) {
    const seen = await read({ gt: after }, page);
    const ids = seen.filter((e) => due(e) !== null && !left(e)).map((e) => e.id);
    if (ids.length > 0) {
      // By id, as every writer of several hours takes them (`moveItem`, an invoice's `lockHours`).
      await tx.$queryRaw`SELECT id FROM time_entry WHERE tenant_id = ${ctx.tenantId} AND id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
      const groups = new Map<string, { snap: RateSnapshot; ids: string[] }>();
      for (const e of await read({ in: ids })) {
        const snap = due(e);
        if (snap === null || left(e)) continue;
        const gets = (bill ? snap.billRateCardId : snap.costRateCardId) ?? "";
        const g = groups.get(gets) ?? { snap, ids: [] };
        g.ids.push(e.id);
        groups.set(gets, g);
        // The client's sums know the price of an hour and never its cost.
        if (bill) touches.push({ projectId: e.projectId, localDate: e.localDate });
      }
      for (const { snap, ids: same } of groups.values()) {
        const { count } = await tx.timeEntry.updateMany({
          where: { tenantId: ctx.tenantId, id: { in: same } },
          data: bill
            ? {
                billRate: snap.billRate,
                currency: snap.billRate !== null ? snap.currency : null,
                rateSource: snap.rateSource,
                billRateCardId: snap.billRateCardId,
              }
            : { costRateCardId: snap.costRateCardId },
        });
        repriced += count;
      }
    }
    if (seen.length < page) break;
    after = seen[seen.length - 1]!.id;
  }
  await recomputeTouched(tx, ctx.tenantId, touches);
  await record(tx, {
    action: "time_entry.repriced",
    targetType: "RateCard",
    targetId: card.id,
    metadata: idsOnly({ mode: since.mode, fromDate: since.fromDate, repriced, skippedLocked, onInvoice }),
  });
  return { repriced, skippedLocked, onInvoice, limited };
}

/** Per attempt: every hour of a workspace can be read, a month's sums are worked out anew, and `lockRates` can wait for both. */
const LOGGED_TX = { timeoutMs: 60_000 } as const;

/**
 * rate:manage_bill / rate:manage_cost (✦ + step-up). Hours already logged are left as
 * they are, unless `alsoLogged`: the reprice in the same go, for whoever holds
 * `time:reprice` as well (slice 158).
 *
 * IT TAKES OVER ON ITS FIRST DAY from whichever rate for the same thing covers it, one
 * that has an end too, and that one ends the day before; begun on the same day, it applies
 * to no day any more. Until slice 158 this was asked with a tick, `closeOpen`, and only an
 * open one could be ended, so a wrong amount for days that are over stood for good.
 *
 * IT LASTS UNTIL THE NEXT ONE BEGINS, where there is one, and goes on otherwise. With
 * nothing but rates that go on, whoever began with one from today, as the form does,
 * could give no price to an hour logged before it. An end the one before it had is not
 * taken over: somebody who ends a rate today and adds the next from today would get one
 * for a day. So `outlasts` tells the last day that one was to have, and the form says it
 * before and the answer after.
 *
 * So two rates for one day are not asked for any more; `rate_card_no_overlap` stays the
 * floor, for a writer that is not this one.
 */
export async function createRateCard(
  ctx: TimeCtx,
  input: {
    kind: RateKind;
    scope: RateScope;
    memberId?: string | null;
    projectId?: string | null;
    serviceId?: string | null;
    amount: string;
    currency: string;
    effectiveFrom: string;
    alsoLogged?: boolean;
  },
): Promise<RateCardView & { appliesTo: string | null; tookOver: boolean; outlasts: string | null; logged: Repriced | null }> {
  const amount = normalizeAmount(input.amount);
  const effectiveFrom = isoDate(input.effectiveFrom);
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail("INVALID_INPUT", "currency");
  if (input.kind === "COST" && !(input.scope === "MEMBER" || input.scope === "TENANT")) {
    fail("INVALID_INPUT", "COST cards are MEMBER or TENANT scoped — never per agreement or project");
  }
  const axes = axesFor(input.scope, input);

  // Retried like `repriceRateCard`, whose rows it may write.
  return retryOnDeadlock(() => withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      await requireKindAccess(tx, ctx, input.kind, "manage");
      if (input.alsoLogged) await requireAccess(tx, ctx.tenantId, ctx.actor, "time:reprice");
      const appliesTo = await assertCardScope(tx, ctx, axes);
      await lockRates(tx, ctx.tenantId);

      const id = randomUUID();
      const from = dateColumn(effectiveFrom);
      const others = await tx.rateCard.findMany({
        where: {
          tenantId: ctx.tenantId,
          kind: input.kind,
          scope: input.scope,
          ...axes,
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }],
        },
        select: { id: true, effectiveFrom: true, effectiveTo: true },
        orderBy: { effectiveFrom: "asc" },
      });
      const there = others.find((c) => c.effectiveFrom <= from);
      // One that applies to no day is not the next.
      const next = others.find((c) => c.effectiveFrom > from && (!c.effectiveTo || c.effectiveTo > c.effectiveFrom));
      const ended = there?.effectiveTo ?? null;
      const outlasts = ended !== null && (!next || ended < next.effectiveFrom) ? addDays(isoDateOf(ended), -1) : null;
      if (there) {
        await tx.rateCard.update({ where: { id: there.id }, data: { effectiveTo: from } });
        await record(tx, {
          action: "rate_card.closed",
          targetType: "RateCard",
          targetId: there.id,
          metadata: idsOnly({ effectiveTo: effectiveFrom, was: there.effectiveTo && isoDateOf(there.effectiveTo), replacedBy: id }),
        });
      }

      const amountCiphertext =
        input.kind === "COST"
          ? await encryptFieldV2(tx, { tenantId: ctx.tenantId, model: "rate_card", rowId: id, field: "amount" }, amount)
          : null;
      const row = await tx.rateCard.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          kind: input.kind,
          scope: input.scope,
          memberId: axes.memberId,
          projectId: axes.projectId,
          serviceId: axes.serviceId,
          amount: input.kind === "BILL" ? amount : null,
          amountCiphertext,
          currency,
          effectiveFrom: from,
          effectiveTo: next?.effectiveFrom ?? null,
          createdByMemberId: ctx.actor.memberId,
        },
        select: viewSelect,
      });
      await record(tx, {
        action: "rate_card.created",
        targetType: "RateCard",
        targetId: id,
        // ids + dates only — never the cost amount (SECURITY.md §9.7.4)
        metadata: idsOnly({
          kind: input.kind,
          scope: input.scope,
          memberId: axes.memberId,
          projectId: axes.projectId,
          serviceId: axes.serviceId,
          currency,
          effectiveFrom,
          effectiveTo: next && isoDateOf(next.effectiveFrom),
        }),
      });
      const logged = input.alsoLogged ? await giveToLogged(tx, ctx, row, { mode: "ALL_UNBILLED", fromDate: null }) : null;
      return { ...toView(row), appliesTo, tookOver: there !== undefined, outlasts, logged };
    }),
    LOGGED_TX,
  ));
}

/**
 * End a card, or end it earlier than it does: the one thing the trigger permits. `lastDay`
 * is the last day it APPLIES: the column holds the day after, the first without it. (Until
 * slice 158 the day itself was stored, and the hours of the "last day" had no rate.) Null
 * takes it back: it applies to no day. Hours that have it keep it, until somebody asks for
 * them to be looked up again.
 */
export async function closeRateCard(ctx: TimeCtx, id: string, lastDay: string | null): Promise<void> {
  const last = lastDay === null ? null : isoDate(lastDay);
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      const card = await tx.rateCard.findFirst({
        where: { tenantId: ctx.tenantId, id },
        select: { kind: true, memberId: true, projectId: true, serviceId: true, effectiveFrom: true, effectiveTo: true },
      });
      if (!card) fail("INVALID_INPUT", "unknown rate card");
      await requireKindAccess(tx, ctx, card!.kind, "manage");
      await assertCardScope(tx, ctx, { memberId: card!.memberId, projectId: card!.projectId, serviceId: card!.serviceId });
      await lockRates(tx, ctx.tenantId);
      // Read again: somebody else's new rate may have ended it while this one waited.
      const { effectiveFrom, effectiveTo } = await tx.rateCard.findFirstOrThrow({
        where: { tenantId: ctx.tenantId, id },
        select: { effectiveFrom: true, effectiveTo: true },
      });
      const first = isoDateOf(effectiveFrom);
      const was = effectiveTo && isoDateOf(effectiveTo);
      if (last !== null && last < first) fail("INVALID_INPUT", "the last day is before the first");
      const to = last === null ? first : addDays(last, 1);
      if (was !== null && to >= was) fail("RATE_CARD_IMMUTABLE", "it ends then already, or earlier");
      await tx.rateCard.update({ where: { id }, data: { effectiveTo: dateColumn(to) } });
      await record(tx, { action: "rate_card.closed", targetType: "RateCard", targetId: id, metadata: idsOnly({ effectiveTo: to, was }) });
    }),
    LOGGED_TX,
  );
}

/**
 * What a rate is for has to be within reach (AUTHZ.md §3: `rate:view_bill` is a scoped
 * code): a project's or an agreement's price is that client's. One for everyone, or for a
 * colleague, is no client's. The rates of the others stood in the list with their amounts,
 * and only the names were missing (slice 158).
 */
async function rateScope(tx: TenantDb, ctx: TimeCtx) {
  const project = await scopeWhere(tx, ctx.actor, { clientField: "clientId", projectField: "id" });
  if (!("OR" in project)) return {};
  const client = await scopeWhere(tx, ctx.actor, { clientField: "clientId" });
  const work = await scopeWhere(tx, ctx.actor, { clientField: "clientId", projectField: "projectId" });
  return {
    AND: [
      { OR: [{ projectId: null }, { project }] },
      // As `listServices` lists the agreements: one of the client's own, or one of a project's.
      { OR: [{ serviceId: null }, { service: { projectId: null, ...client } }, { service: { projectId: { not: null }, ...work } }] },
    ],
  };
}

/** rate:view_bill — BILL cards with amounts (optionally filtered), of what the reader reaches. */
export async function listBillRateCards(
  ctx: TimeCtx,
  filter?: { projectId?: string; memberId?: string; serviceId?: string; scope?: RateScope; openOnly?: boolean },
): Promise<RateCardView[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "rate:view_bill");
    if (filter?.projectId) await assertInScope(tx, ctx.actor, { projectId: filter.projectId });
    const reach = await rateScope(tx, ctx);
    const rows = await tx.rateCard.findMany({
      where: {
        tenantId: ctx.tenantId,
        kind: "BILL",
        ...(filter?.scope ? { scope: filter.scope } : {}),
        ...(filter?.projectId ? { projectId: filter.projectId } : {}),
        ...(filter?.memberId ? { memberId: filter.memberId } : {}),
        ...(filter?.serviceId ? { serviceId: filter.serviceId } : {}),
        ...(filter?.openOnly ? { effectiveTo: null } : {}),
        ...reach,
      },
      orderBy: [{ scope: "asc" }, { effectiveFrom: "desc" }],
      select: viewSelect,
    });
    return rows.map(toView);
  });
}

/** rate:view_cost (✦ enrolment) — COST cards WITHOUT amounts (metadata only). */
export async function listCostRateCards(ctx: TimeCtx): Promise<RateCardView[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "rate:view_cost");
    const rows = await tx.rateCard.findMany({
      where: { tenantId: ctx.tenantId, kind: "COST" },
      orderBy: [{ scope: "asc" }, { effectiveFrom: "desc" }],
      select: viewSelect,
    });
    return rows.map(toView);
  });
}

/**
 * rate:view_cost ✦ + fresh factor: decrypt a handful of COST cards
 * (a cost aggregation is SUM(seconds) GROUP BY cost_rate_card_id → this).
 * Audited once per call with the ids — never the amounts.
 */
export async function revealCostRates(
  ctx: TimeCtx,
  cardIds: readonly string[],
): Promise<Record<string, string>> {
  if (cardIds.length === 0) return {};
  if (cardIds.length > 50) fail("INVALID_INPUT", "too many cards in one reveal");
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "rate:view_cost");
    await requireRecentMfa(ctx.actor, COST_REVEAL_WINDOW_MINUTES);
    const rows = await tx.rateCard.findMany({
      where: { tenantId: ctx.tenantId, kind: "COST", id: { in: [...cardIds] } },
      omit: { amountCiphertext: false },
    });
    const out: Record<string, string> = {};
    for (const r of rows) {
      if (!r.amountCiphertext) continue;
      out[r.id] = await decryptFieldV2(
        tx,
        { tenantId: ctx.tenantId, model: "rate_card", rowId: r.id, field: "amount" },
        r.amountCiphertext,
      );
    }
    await record(tx, {
      action: "rate_card.cost_revealed",
      targetType: "RateCard",
      targetId: rows[0]?.id,
      metadata: { count: rows.length, ids: rows.map((r) => r.id) },
    });
    return out;
  });
}

/**
 * time:reprice — the audited correction command (DATA_MODEL.md §6.15
 * "Reprice"): the hours already logged that this card applies to get it, and
 * those that carry it although it no longer applies to them get the one that
 * does, or none (`giveToLogged`), in FROM_DATE or ALL_UNBILLED scope; every touched
 * (project, month) summary is recomputed in the same transaction. For what
 * hours COST it asks for `rate:manage_cost` ✦ as well, as putting the cost in
 * does: `time:reprice` is an administrator's too, who may not know of it.
 */
export async function repriceRateCard(
  ctx: TimeCtx,
  input: { rateCardId: string; mode: "FROM_DATE" | "ALL_UNBILLED"; fromDate?: string },
  /** For the tests: how many rows are read at a time. */
  page?: number,
): Promise<Repriced> {
  const fromDate = input.mode === "FROM_DATE" ? isoDate(input.fromDate ?? "") : null;
  // RETRIED ON A DEADLOCK, as `copyWeek` is. Two of these no longer meet:
  // they queue on `lockRates`, and take their hours by id (slice 158; until
  // then the order was that of the groups they were written in). What is
  // left is a writer of other rows that has one of these hours: a cure for
  // whatever nobody has thought of, and it costs nothing while it is not
  // needed.
  //
  // Safe to re-run for the reason every use of this helper is: Postgres
  // has already rolled the victim back, so the re-read, the regrouping
  // and the counters all start from nothing. The 60 s budget is per
  // ATTEMPT, which is the right shape — a reprice that was killed for
  // taking too long is not a deadlock and is not retried here.
  return retryOnDeadlock(() => withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) =>
      guarded(async () => {
        await requireAccess(tx, ctx.tenantId, ctx.actor, "time:reprice");
        await lockRates(tx, ctx.tenantId);
        const card = await tx.rateCard.findFirst({
          where: { tenantId: ctx.tenantId, id: input.rateCardId },
          select: { id: true, kind: true, memberId: true, projectId: true, serviceId: true, effectiveFrom: true, effectiveTo: true },
        });
        if (!card) fail("INVALID_INPUT", "unknown rate card");
        if (card!.kind === "COST") await requireKindAccess(tx, ctx, "COST", "manage");
        await assertCardScope(tx, ctx, { memberId: card!.memberId, projectId: card!.projectId, serviceId: card!.serviceId });
        return giveToLogged(tx, ctx, card!, { mode: input.mode, fromDate }, page);
      }),
    LOGGED_TX,
  ));
}

import { randomUUID } from "node:crypto";

import { record } from "@/audit/record";
import { assertInScope, requireRecentMfa } from "@/authz/authorize";
import { decryptFieldV2, encryptFieldV2 } from "@/crypto/field-encryption";
import { withTenant, type TenantDb } from "@/db";
import { requireAccess } from "@/entitlements/resolver";
import { amountText } from "@/lib/amount";
import { dateColumn, isoDateOf } from "@/lib/duration";
import { fail } from "@/lib/domain-error";
import { retryOnDeadlock } from "@/lib/retry";

import { guarded, idsOnly, principalOf, type TimeCtx } from "./ctx";
import { recomputeTouched } from "./summary";

/**
 * Rates (DATA_MODEL.md §6.15 "Rate resolution", plan §3.3, D4):
 *  - RateCard rows are IMMUTABLE (trigger) — a change = close + insert;
 *  - resolution happens at entry WRITE, never at read, and the entry
 *    stores a plaintext BILL snapshot + the card ids (cost = id only);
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
  effectiveTo: string | null;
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

/**
 * rate:manage_bill / rate:manage_cost (✦ + step-up). `closeOpen` closes
 * the currently open card of the same dimension at `effectiveFrom` in
 * the same transaction — the "change a rate" gesture; the UI wording is
 * pinned: "applies from <date>; past entries unchanged; use Reprice to
 * correct history". A conflicting open card without closeOpen is a
 * RATE_OVERLAP (the EXCLUDE constraint decides, not the app).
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
    closeOpen?: boolean;
  },
): Promise<RateCardView & { appliesTo: string | null }> {
  const amount = normalizeAmount(input.amount);
  const effectiveFrom = isoDate(input.effectiveFrom);
  const currency = input.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) fail("INVALID_INPUT", "currency");
  if (input.kind === "COST" && !(input.scope === "MEMBER" || input.scope === "TENANT")) {
    fail("INVALID_INPUT", "COST cards are MEMBER or TENANT scoped — never per agreement or project");
  }
  const axes = axesFor(input.scope, input);

  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      await requireKindAccess(tx, ctx, input.kind, "manage");
      const appliesTo = await assertCardScope(tx, ctx, axes);

      if (input.closeOpen) {
        const open = await tx.rateCard.findFirst({
          where: {
            tenantId: ctx.tenantId,
            kind: input.kind,
            scope: input.scope,
            memberId: axes.memberId,
            projectId: axes.projectId,
            serviceId: axes.serviceId,
            effectiveTo: null,
          },
          select: { id: true, effectiveFrom: true },
        });
        if (open) {
          if (isoDateOf(open.effectiveFrom) > effectiveFrom) fail("RATE_OVERLAP", "new card starts before the open one");
          await tx.rateCard.update({ where: { id: open.id }, data: { effectiveTo: dateColumn(effectiveFrom) } });
          await record(tx, {
            action: "rate_card.closed",
            targetType: "RateCard",
            targetId: open.id,
            metadata: { effectiveTo: effectiveFrom, replacedBy: "new" },
          });
        }
      }

      const id = randomUUID();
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
          effectiveFrom: dateColumn(effectiveFrom),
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
        }),
      });
      return { ...toView(row), appliesTo };
    }),
  );
}

/** Close an open card (the only mutation the trigger permits). */
export async function closeRateCard(ctx: TimeCtx, id: string, effectiveTo: string): Promise<void> {
  const to = isoDate(effectiveTo);
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) =>
    guarded(async () => {
      const card = await tx.rateCard.findFirst({
        where: { tenantId: ctx.tenantId, id },
        select: { kind: true, memberId: true, projectId: true, serviceId: true, effectiveFrom: true, effectiveTo: true },
      });
      if (!card) fail("INVALID_INPUT", "unknown rate card");
      await requireKindAccess(tx, ctx, card!.kind, "manage");
      await assertCardScope(tx, ctx, { memberId: card!.memberId, projectId: card!.projectId, serviceId: card!.serviceId });
      if (card!.effectiveTo) fail("RATE_CARD_IMMUTABLE", "already closed");
      if (isoDateOf(card!.effectiveFrom) > to) fail("INVALID_INPUT", "effectiveTo before effectiveFrom");
      await tx.rateCard.update({ where: { id }, data: { effectiveTo: dateColumn(to) } });
      await record(tx, { action: "rate_card.closed", targetType: "RateCard", targetId: id, metadata: { effectiveTo: to } });
    }),
  );
}

/** rate:view_bill — BILL cards with amounts (optionally filtered). */
export async function listBillRateCards(
  ctx: TimeCtx,
  filter?: { projectId?: string; memberId?: string; serviceId?: string; scope?: RateScope; openOnly?: boolean },
): Promise<RateCardView[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "rate:view_bill");
    if (filter?.projectId) await assertInScope(tx, ctx.actor, { projectId: filter.projectId });
    const rows = await tx.rateCard.findMany({
      where: {
        tenantId: ctx.tenantId,
        kind: "BILL",
        ...(filter?.scope ? { scope: filter.scope } : {}),
        ...(filter?.projectId ? { projectId: filter.projectId } : {}),
        ...(filter?.memberId ? { memberId: filter.memberId } : {}),
        ...(filter?.serviceId ? { serviceId: filter.serviceId } : {}),
        ...(filter?.openOnly ? { effectiveTo: null } : {}),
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
 * "Reprice"): re-resolve the snapshot of every UNBILLED entry that points
 * at `rateCardId` (bill or cost), in FROM_DATE or ALL_UNBILLED scope;
 * locked entries are SKIPPED AND COUNTED (the contract exists before
 * Phase 4's locks do); every touched (project, month) summary is
 * recomputed in the same transaction.
 */
export async function repriceRateCard(
  ctx: TimeCtx,
  input: { rateCardId: string; mode: "FROM_DATE" | "ALL_UNBILLED"; fromDate?: string },
): Promise<{ repriced: number; skippedLocked: number }> {
  const fromDate = input.mode === "FROM_DATE" ? isoDate(input.fromDate ?? "") : null;
  // RETRIED ON A DEADLOCK, for the same reason `copyWeek` is and found
  // in the same review. This is the second multi-row `time_entry` writer
  // in the module and `rank-lock.ts` never listed it: the rows are read
  // by `startedAt` but WRITTEN as one `updateMany` per distinct
  // resulting snapshot, so the lock order is the GROUPING's, not the
  // read's. Two reprices of different cards over overlapping entries
  // group differently and can therefore take the same rows in opposite
  // orders. Nothing on either side recovered before this.
  //
  // Safe to re-run for the reason every use of this helper is: Postgres
  // has already rolled the victim back, so the re-read, the regrouping
  // and the counters all start from nothing. The 60 s budget below is
  // per ATTEMPT, which is the right shape — a reprice that was killed
  // for taking too long is not a deadlock and is not retried here.
  return retryOnDeadlock(() => withTenant(
    ctx.tenantId,
    principalOf(ctx),
    async (tx) =>
      guarded(async () => {
        await requireAccess(tx, ctx.tenantId, ctx.actor, "time:reprice");
        const card = await tx.rateCard.findFirst({
          where: { tenantId: ctx.tenantId, id: input.rateCardId },
          select: { id: true, kind: true, memberId: true, projectId: true, serviceId: true },
        });
        if (!card) fail("INVALID_INPUT", "unknown rate card");
        await assertCardScope(tx, ctx, { memberId: card!.memberId, projectId: card!.projectId, serviceId: card!.serviceId });
        const entries = await tx.timeEntry.findMany({
          // Never an hour billed or marked (slice 110): on an invoice its rate
          // is the line's; billed elsewhere or written off, at the rate it
          // was. "ALL_UNBILLED" means it.
          where: {
            tenantId: ctx.tenantId,
            deletedAt: null,
            invoiceLineId: null,
            billedExternallyAt: null,
            writtenOffAt: null,
            OR: [{ billRateCardId: card!.id }, { costRateCardId: card!.id }],
            ...(fromDate ? { localDate: { gte: dateColumn(fromDate) } } : {}),
          },
          select: {
            id: true,
            memberId: true,
            projectId: true,
            serviceId: true,
            localDate: true,
            billable: true,
            lockedReason: true,
          },
          orderBy: { startedAt: "asc" },
          take: 5000,
        });
        let repriced = 0;
        let skippedLocked = 0;
        const touches: { projectId: string | null; localDate: Date }[] = [];
        // The tenant's cards ONCE (not one findMany per entry), the tier
        // pick in memory, and one updateMany per distinct resulting
        // snapshot — a 5 000-entry reprice is a handful of statements, not
        // ten thousand round trips inside one transaction.
        const allCards: DatedCandidate[] = await tx.rateCard.findMany({
          where: { tenantId: ctx.tenantId },
          select: { ...candidateSelect, effectiveFrom: true, effectiveTo: true },
        });
        const groups = new Map<string, { snap: RateSnapshot; ids: string[] }>();
        for (const e of entries) {
          if (e.lockedReason) {
            skippedLocked += 1;
            continue;
          }
          const snap = pickSnapshot(
            allCards.filter((c) => c.effectiveFrom <= e.localDate && (c.effectiveTo === null || c.effectiveTo > e.localDate)),
            { memberId: e.memberId, projectId: e.projectId, serviceId: e.serviceId, billable: e.billable },
          );
          const key = JSON.stringify(snap);
          const g = groups.get(key) ?? { snap, ids: [] };
          g.ids.push(e.id);
          groups.set(key, g);
          touches.push({ projectId: e.projectId, localDate: e.localDate });
        }
        for (const { snap, ids } of groups.values()) {
          // The marks again HERE, re-checked under each row's lock (the
          // design review's low): the read above holds no lock, and an hour
          // put on an invoice meanwhile keeps the rate it was billed at.
          const updated = await tx.timeEntry.updateMany({
            where: { id: { in: ids }, invoiceLineId: null, billedExternallyAt: null, writtenOffAt: null },
            data: {
              billRate: snap.billRate,
              currency: snap.billRate !== null ? snap.currency : null,
              rateSource: snap.rateSource,
              billRateCardId: snap.billRateCardId,
              costRateCardId: snap.costRateCardId,
            },
          });
          repriced += updated.count;
        }
        await recomputeTouched(tx, ctx.tenantId, touches);
        await record(tx, {
          action: "time_entry.repriced",
          targetType: "RateCard",
          targetId: card!.id,
          metadata: idsOnly({ mode: input.mode, fromDate, repriced, skippedLocked }),
        });
        return { repriced, skippedLocked };
      }),
    { timeoutMs: 60_000 },
  ));
}

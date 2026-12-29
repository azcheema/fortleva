import { record } from "@/audit/record";
import { assertInScope, scopeWhere, type MemberActor } from "@/authz/authorize";
import { deny } from "@/authz/errors";
import { clean } from "@/clients/service";
import { withTenant, type TenantDb } from "@/db";
import { hasAccess, requireAccess } from "@/entitlements/resolver";
import type {
  BillingInterval,
  ServiceKind,
  ServiceStatus,
  Visibility,
} from "@/generated/prisma/enums";
import { amountText } from "@/lib/amount";
import { fail } from "@/lib/domain-error";
import { dateColumn, localDateString } from "@/lib/duration";
import { newId } from "@/lib/ids";
import { addDays } from "@/lib/week";
import { resolveZone } from "@/modules/time/ctx";
import { readPreferences } from "@/preferences/service";

import { anchorOf, renewalFrom } from "./renewal-dates";

/**
 * Services — what the client buys, as a RECORD with renewal dates
 * (DATA_MODEL.md §6.6); no billing engine (Phase 4). Client-level rows
 * (projectId null) are reachable through DIRECT client scope only;
 * project-level rows through the project axis. internalNotes is
 * INTERNAL-ONLY. Permissions service:*; audit service.*.
 */

export type ServiceCtx = {
  readonly tenantId: string;
  /** From requireTenantContext() — never from form params. */
  readonly actor: MemberActor;
};

const principalOf = (ctx: ServiceCtx) =>
  ({ type: "member", id: ctx.actor.memberId }) as const;

export type ServiceRow = {
  id: string;
  clientId: string;
  projectId: string | null;
  projectKey: string | null;
  name: string;
  description: string | null;
  kind: ServiceKind;
  billingInterval: BillingInterval | null;
  /** Decimal(12,2) as a string — never a float on the wire. */
  priceExVat: string | null;
  currency: string | null;
  status: ServiceStatus;
  startedAt: Date | null;
  renewsAt: Date | null;
  /** The day of the month the job keeps it on (`renewal-dates.ts`), or null: the date's own. */
  renewalDay: number | null;
  endsAt: Date | null;
  internalNotes: string | null;
  visibility: Visibility;
  /** Slice 113b (C88 (e)): "Invoice each renewal" — the renewal job drafts its invoices. */
  invoiceRenewals: boolean;
  /** The last day its invoices have been drafted for, or null. */
  invoicedThrough: Date | null;
  /** The renewal day it is invoiced from however late the job comes, or null (`invoiceFromOf`, below). */
  invoiceFrom: Date | null;
  updatedAt: Date;
};

const toRow = (s: {
  id: string;
  clientId: string;
  projectId: string | null;
  project: { key: string } | null;
  name: string;
  description: string | null;
  kind: ServiceKind;
  billingInterval: BillingInterval | null;
  priceExVat: { toString(): string } | null;
  currency: string | null;
  status: ServiceStatus;
  startedAt: Date | null;
  renewsAt: Date | null;
  renewalDay: number | null;
  endsAt: Date | null;
  internalNotes: string | null;
  visibility: Visibility;
  invoiceRenewals: boolean;
  invoicedThrough: Date | null;
  invoiceFrom: Date | null;
  updatedAt: Date;
}): ServiceRow => ({
  id: s.id,
  clientId: s.clientId,
  projectId: s.projectId,
  projectKey: s.project?.key ?? null,
  name: s.name,
  description: s.description,
  kind: s.kind,
  billingInterval: s.billingInterval,
  priceExVat: s.priceExVat === null ? null : s.priceExVat.toString(),
  currency: s.currency,
  status: s.status,
  startedAt: s.startedAt,
  renewsAt: s.renewsAt,
  renewalDay: s.renewalDay,
  endsAt: s.endsAt,
  internalNotes: s.internalNotes,
  visibility: s.visibility,
  invoiceRenewals: s.invoiceRenewals,
  invoicedThrough: s.invoicedThrough,
  invoiceFrom: s.invoiceFrom,
  updatedAt: s.updatedAt,
});

/**
 * service:view. `clientId` lists the client's services (client-level ∪
 * its projects' — each under its own scope term); `projectId` lists one
 * project's. Neither ⇒ every service in scope. The project's key is for
 * whoever may read projects, as its name is on the client's page (AUTHZ.md §4).
 */
export async function listServices(
  ctx: ServiceCtx,
  filter: { clientId?: string; projectId?: string } = {},
): Promise<ServiceRow[]> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:view");
    const seesProjects = await hasAccess(tx, ctx.tenantId, ctx.actor, "project:view");
    const clientScope = await scopeWhere(tx, ctx.actor, { clientField: "clientId" });
    const projectScope = await scopeWhere(tx, ctx.actor, {
      clientField: "clientId",
      projectField: "projectId",
    });
    const rows = await tx.service.findMany({
      where: {
        ...(filter.clientId ? { clientId: filter.clientId } : {}),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        OR: [
          { projectId: null, ...clientScope },
          { projectId: { not: null }, ...projectScope },
        ],
      },
      orderBy: [{ status: "asc" }, { renewsAt: "asc" }, { name: "asc" }],
      include: { project: { select: { key: true } } },
    });
    return rows.map((row) => toRow(seesProjects ? row : { ...row, project: null }));
  });
}

const assertTarget = async (
  tx: TenantDb,
  actor: MemberActor,
  clientId: string,
  projectId: string | null,
): Promise<void> => {
  if (projectId) {
    await assertInScope(tx, actor, { projectId });
    const p = await tx.project.findFirst({ where: { id: projectId }, select: { clientId: true } });
    if (!p) deny("NOT_FOUND");
    if (p!.clientId !== clientId) fail("CLIENT_MISMATCH");
  } else {
    await assertInScope(tx, actor, { clientId });
  }
};

/** Decimal(12,2) input: "1 200,50" / "1200.50" ⇒ "1200.50"; null clears. */
export const parsePrice = (raw: string | null | undefined): string | null => {
  const s = clean(raw);
  return s === null ? null : (amountText(s) ?? fail("INVALID_INPUT", "price"));
};

export type ServiceInput = {
  clientId: string;
  projectId?: string | null;
  name: string;
  description?: string | null;
  kind: ServiceKind;
  billingInterval?: BillingInterval | null;
  priceExVat?: string | null;
  currency?: string | null;
  startedAt?: Date | null;
  renewsAt?: Date | null;
  endsAt?: Date | null;
  internalNotes?: string | null;
  visibility?: Visibility;
  /** Slice 113b: "Invoice each renewal" (default on — C88 (e)). */
  invoiceRenewals?: boolean;
};

/**
 * A day the form sent: none, or a real date in 2000–2199. A browser's date
 * input takes a five-digit year, and a typo would otherwise be stored —
 * and, since slice 113, move a renewal date on by centuries or bill one
 * (invoices and assets hold the same range).
 */
export function checkDay(d: Date | null | undefined, field: string): Date | null {
  if (d === undefined || d === null) return null;
  const year = d.getUTCFullYear();
  if (Number.isNaN(d.getTime()) || year < 2000 || year > 2199) return fail("INVALID_INPUT", field);
  return d;
}

/**
 * The longest name an agreement may have — the form's own limit, held here
 * too (slice 113's security review): the name reaches the client's portal
 * and the reminder mails, and a crafted post is not bound by `maxLength`.
 */
export const SERVICE_NAME_MAX = 200;

const checkName = (raw: string | null | undefined): string => {
  const name = clean(raw);
  if (!name) return fail("NAME_REQUIRED");
  if (name.length > SERVICE_NAME_MAX) return fail("INVALID_INPUT", "name");
  return name;
};

/** A value as the audit row keeps it: a date as the day it names (`YYYY-MM-DD`), anything else as text, none as null. */
const dayText = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v);

/**
 * The fields whose old and new VALUES the audit row keeps (slice 113's
 * security review): what an agreement is billed and when — from slice 113b
 * they draft invoices. Staff-only facts; never `internalNotes` or the
 * description, which are named only.
 */
const VALUED_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "kind",
  "billingInterval",
  "priceExVat",
  "currency",
  "startedAt",
  "renewsAt",
  "endsAt",
  "invoiceRenewals",
]);

/**
 * THE DAY AN AGREEMENT IS INVOICED FROM, HOWEVER LATE THE JOB COMES (slice 158; C88 (e)): the
 * first renewal from today on, as a member writes its date: that very day while it is still to
 * come, the next one where it has passed. The renewal job drafts no period that has already
 * begun, as it cannot tell one that was written too late from one it came too late for itself.
 * Written in the evening, after that day's last run, an agreement from today had begun by the
 * next one: its date moved on to the next renewal, and the first month was never invoiced, nor
 * was anything said. Written with the date, with the switch "Invoice each renewal", and as a
 * paused one runs again: each of them says from when. The date's own move writes it too, and
 * moves it on where that day went by with nothing owed (`renewals.ts`).
 */
function invoiceFromOf(renewsAt: Date | null, interval: BillingInterval | null, renewalDay: number | null, today: string): Date | null {
  const day = dayText(renewsAt);
  const anchorDay = day === null ? null : anchorOf(day, renewalDay);
  if (day === null || anchorDay === null || interval === null) return null;
  const first = renewalFrom(day, today, interval, anchorDay);
  return first === null ? null : dateColumn(first.next);
}

/** The workspace's day, or the member's own while theirs is still the day before: they pick a date in their calendar. */
async function earliestToday(tx: TenantDb, ctx: ServiceCtx): Promise<string> {
  const { timezone, prefs } = await resolveZone(tx, ctx.tenantId, ctx.actor.memberId);
  const now = new Date();
  const [own, workspace] = [localDateString(now, timezone), localDateString(now, prefs.timezone)];
  return own < workspace ? own : workspace;
}

/** The agreement as it stands, held to the end of the transaction: the renewal jobs and a colleague write it too. */
async function heldService(tx: TenantDb, tenantId: string, serviceId: string) {
  await tx.$queryRaw`SELECT 1 FROM service WHERE tenant_id = ${tenantId} AND id = ${serviceId} FOR UPDATE`;
  return tx.service.findFirst({ where: { id: serviceId } });
}

/** service:create; scoped on the project (if any) else the client, directly. */
export async function createService(ctx: ServiceCtx, input: ServiceInput): Promise<{ id: string }> {
  const name = checkName(input.name);
  const price = parsePrice(input.priceExVat);
  const currency = clean(input.currency)?.toUpperCase() ?? null;
  if (currency && !/^[A-Z]{3}$/.test(currency)) fail("INVALID_INPUT", "currency");
  const startedAt = checkDay(input.startedAt, "startedAt");
  const renewsAt = checkDay(input.renewsAt, "renewsAt");
  const endsAt = checkDay(input.endsAt, "endsAt");
  const id = newId();
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:create");
    await assertTarget(tx, ctx.actor, input.clientId, input.projectId ?? null);
    const interval = input.kind === "RECURRING" ? (input.billingInterval ?? "MONTHLY") : null;
    const renews = input.kind === "RECURRING" ? renewsAt : null;
    await tx.service.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        clientId: input.clientId,
        projectId: input.projectId ?? null,
        name,
        description: clean(input.description),
        kind: input.kind,
        billingInterval: interval,
        priceExVat: price,
        currency,
        startedAt,
        renewsAt: renews,
        endsAt,
        internalNotes: clean(input.internalNotes),
        visibility: input.visibility ?? "INTERNAL",
        invoiceRenewals: input.invoiceRenewals ?? true,
        invoiceFrom: invoiceFromOf(renews, interval, null, await earliestToday(tx, ctx)),
      },
    });
    await record(tx, {
      action: "service.created",
      targetType: "Service",
      targetId: id,
      metadata: { clientId: input.clientId, projectId: input.projectId ?? null, kind: input.kind },
    });
  });
  return { id };
}

export type ServicePatch = Partial<Omit<ServiceInput, "clientId" | "projectId">>;

/** service:edit — changed field NAMES in the audit row (never internalNotes' value). */
export async function updateService(
  ctx: ServiceCtx,
  serviceId: string,
  patch: ServicePatch,
): Promise<{ changed: string[] }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:edit");
    const s = await heldService(tx, ctx.tenantId, serviceId);
    if (!s) deny("NOT_FOUND");
    await assertTarget(tx, ctx.actor, s!.clientId, s!.projectId);
    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    const values: Record<string, { from: string | null; to: string | null }> = {};
    const set = (field: string, next: unknown, cur: unknown) => {
      const same =
        next instanceof Date && cur instanceof Date
          ? next.getTime() === cur.getTime()
          : next === cur;
      if (!same) {
        data[field] = next;
        changed.push(field);
        if (VALUED_FIELDS.has(field)) values[field] = { from: dayText(cur), to: dayText(next) };
      }
    };
    if ("name" in patch) set("name", checkName(patch.name), s!.name);
    if ("description" in patch) set("description", clean(patch.description), s!.description);
    if ("kind" in patch && patch.kind) set("kind", patch.kind, s!.kind);
    // The kind's rules on every edit, as on create (slice 113): a one-time
    // agreement has no interval and no renewal date; a recurring one always
    // has an interval. Applied whatever the patch names, so a kind changed
    // alone never leaves a one-time agreement renewing.
    const kind = "kind" in patch && patch.kind ? patch.kind : s!.kind;
    const interval =
      kind === "RECURRING" ? (("billingInterval" in patch ? patch.billingInterval : s!.billingInterval) ?? "MONTHLY") : null;
    set("billingInterval", interval, s!.billingInterval);
    const renewsAt = kind === "RECURRING" ? ("renewsAt" in patch ? checkDay(patch.renewsAt, "renewsAt") : s!.renewsAt) : null;
    set("renewsAt", renewsAt, s!.renewsAt);
    // A date a person sets is the new anchor: the day the job kept goes
    // (`renewal-dates.ts`). Not a field anyone reads, so not in `changed`.
    if (changed.includes("renewsAt")) data.renewalDay = null;
    if ("priceExVat" in patch) {
      set("priceExVat", parsePrice(patch.priceExVat), s!.priceExVat === null ? null : s!.priceExVat.toString());
    }
    if ("currency" in patch) {
      const currency = clean(patch.currency)?.toUpperCase() ?? null;
      if (currency && !/^[A-Z]{3}$/.test(currency)) fail("INVALID_INPUT", "currency");
      set("currency", currency, s!.currency);
    }
    if ("startedAt" in patch) set("startedAt", checkDay(patch.startedAt, "startedAt"), s!.startedAt);
    if ("endsAt" in patch) set("endsAt", checkDay(patch.endsAt, "endsAt"), s!.endsAt);
    // An ENDED agreement's end is the day it was ended (slice 113's code
    // review): never moved on or cleared afterwards — a stale page included.
    if (changed.includes("endsAt") && s!.status === "ENDED") fail("AGREEMENT_ENDED");
    if ("internalNotes" in patch) set("internalNotes", clean(patch.internalNotes), s!.internalNotes);
    if ("visibility" in patch && patch.visibility) set("visibility", patch.visibility, s!.visibility);
    // Slice 113b (C88 (e)): off, the renewal job drafts nothing for it; on
    // again, from its next renewal. A period that has begun only where it goes
    // on without a gap from what was drafted (`invoiced_through` stays): the
    // switch pressed off and on again by mistake loses nobody a month.
    if ("invoiceRenewals" in patch && typeof patch.invoiceRenewals === "boolean") {
      set("invoiceRenewals", patch.invoiceRenewals, s!.invoiceRenewals);
    }
    if (changed.length === 0) return { changed };
    // Not in `changed` either: what the date and the hour it was written at say already.
    if (changed.includes("renewsAt") || changed.includes("invoiceRenewals")) {
      const renewalDay = changed.includes("renewsAt") ? null : s!.renewalDay;
      data.invoiceFrom = invoiceFromOf(renewsAt, interval, renewalDay, await earliestToday(tx, ctx));
    }
    await tx.service.update({ where: { id: serviceId }, data, select: { id: true } });
    await record(tx, {
      action: "service.updated",
      targetType: "Service",
      targetId: serviceId,
      metadata: { clientId: s!.clientId, fields: changed, values },
    });
    return { changed };
  });
}

/** service:edit — status ENDED with endsAt (default now); PAUSED/ACTIVE via setServiceStatus. */
export async function setServiceStatus(
  ctx: ServiceCtx,
  serviceId: string,
  status: ServiceStatus,
): Promise<{ changed: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:edit");
    const s = await heldService(tx, ctx.tenantId, serviceId);
    if (!s) deny("NOT_FOUND");
    await assertTarget(tx, ctx.actor, s!.clientId, s!.projectId);
    if (s!.status === status) return { changed: false };
    // ENDING is "it ends today" (slice 113): its end is today — the
    // workspace's day, as a date — unless an EARLIER end is already set. A
    // later one would leave an ended agreement saying it runs on (and, from
    // slice 113b, decide what its last invoice bills).
    let endsAt: Date | null = null;
    if (status === "ENDED") {
      const today = dateColumn(localDateString(new Date(), (await readPreferences(tx, ctx.tenantId)).timezone));
      endsAt = s!.endsAt !== null && s!.endsAt.getTime() < today.getTime() ? s!.endsAt : today;
    }
    await tx.service.update({
      where: { id: serviceId },
      data: { status, ...(endsAt !== null ? { endsAt } : {}) },
      select: { id: true },
    });
    await record(tx, {
      action: status === "ENDED" ? "service.ended" : "service.updated",
      targetType: "Service",
      targetId: serviceId,
      // An end date ending wrote over is kept in the trail (the security review's low).
      metadata: {
        clientId: s!.clientId,
        from: s!.status,
        to: status,
        ...(endsAt !== null && s!.endsAt?.getTime() !== endsAt.getTime() ? { endsAt: { from: dayText(s!.endsAt), to: dayText(endsAt) } } : {}),
      },
    });
    return { changed: true };
  });
}

export const endService = (ctx: ServiceCtx, serviceId: string) =>
  setServiceStatus(ctx, serviceId, "ENDED");

/**
 * service:edit — PAUSE a running agreement, or let a paused one RUN again
 * (slice 113: its row's menu, one click each way). An ended agreement stays
 * ended (`AGREEMENT_ENDED` — the UI offers neither verb on one). A paused
 * agreement's renewal date does not move and nothing is drafted for it;
 * running again, a date that passed meanwhile moves on with the next run
 * and nothing is billed for the time it was paused (`renewals.ts`).
 */
export async function setAgreementRunning(ctx: ServiceCtx, serviceId: string, running: boolean): Promise<{ changed: boolean }> {
  return withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:edit");
    const s = await heldService(tx, ctx.tenantId, serviceId);
    if (!s) return deny("NOT_FOUND");
    await assertTarget(tx, ctx.actor, s.clientId, s.projectId);
    if (s.status === "ENDED") return fail("AGREEMENT_ENDED");
    const status: ServiceStatus = running ? "ACTIVE" : "PAUSED";
    if (s.status === status) return { changed: false };
    // Running again (slice 113b; the design review's #7): what was drafted up
    // to a day already past is forgotten, so the paused time is never billed —
    // the renewal job drafts late only a period drafted WITHOUT a gap up to it, or the first one
    // from today on (`invoiceFromOf`). Not what was drafted up to yesterday: nothing was
    // paused since, and a colleague whose calendar still says yesterday could write that very
    // day as the next renewal, a day that is on an invoice.
    let forget = false;
    let from: { invoiceFrom?: Date | null } = {};
    if (running) {
      const today = await earliestToday(tx, ctx);
      forget = s.invoicedThrough !== null && dayText(s.invoicedThrough)! < addDays(today, -1);
      from = { invoiceFrom: invoiceFromOf(s.renewsAt, s.billingInterval, s.renewalDay, today) };
    }
    await tx.service.update({
      where: { id: serviceId },
      data: { status, ...from, ...(forget ? { invoicedThrough: null } : {}) },
      select: { id: true },
    });
    await record(tx, {
      action: "service.updated",
      targetType: "Service",
      targetId: serviceId,
      // What it had been drafted up to is kept in the trail when it is forgotten
      // (the security review of 113b: whether a pause was ever billed hangs on it).
      metadata: {
        clientId: s.clientId,
        from: s.status,
        to: status,
        ...(forget ? { invoicedThrough: { from: dayText(s.invoicedThrough), to: null } } : {}),
      },
    });
    return { changed: true };
  });
}

/**
 * service:delete — hard delete of a record. Its renewal lines on invoices keep
 * its id as a SNAPSHOT (no foreign key — slice 113b): an issued invoice is its
 * record for good, and a draft's lines are the person's to keep or remove.
 */
export async function deleteService(ctx: ServiceCtx, serviceId: string): Promise<void> {
  await withTenant(ctx.tenantId, principalOf(ctx), async (tx) => {
    await requireAccess(tx, ctx.tenantId, ctx.actor, "service:delete");
    const s = await tx.service.findFirst({ where: { id: serviceId } });
    if (!s) deny("NOT_FOUND");
    await assertTarget(tx, ctx.actor, s!.clientId, s!.projectId);
    await tx.service.delete({ where: { id: serviceId } });
    await record(tx, {
      action: "service.deleted",
      targetType: "Service",
      targetId: serviceId,
      metadata: { clientId: s!.clientId, projectId: s!.projectId },
    });
  });
}

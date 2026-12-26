import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AuthzError } from "@/authz/errors";
import { withTenant, type TenantDb } from "@/db";
import { DomainError } from "@/lib/domain-error";
import { todayIn } from "@/lib/due-date";
import { addDays } from "@/lib/week";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";

import { createExport, exportFile, pendingForFiles, updateBookkeepingSettings } from "./bookkeeping";
import { readEarlierPayments, type ShownPayment } from "./correction";
import { createCreditDraft, creditInFull } from "./credit";
import { addLine, createDraft, deleteDraft, getInvoice, setDraftVatProfile, updateDraftDetails, updateLine } from "./drafts";
import { LIST_COLUMNS, LIST_EVENTS, type ListWords } from "./invoice-list";
import { issueInvoice } from "./issue";
import { markInvoicePaid, markInvoiceUnpaid } from "./send";
import { updateCompanyDetails, updatePaymentDetails } from "./seller";
import { setFirstInvoiceNumber } from "./series";
import { VAT_PROFILES } from "./vat";

/**
 * A CORRECTED COPY PAID WITH ITS ORIGINAL'S PAYMENT — against the real
 * database and the real `app_runtime` role (slice 140; founder decision C116;
 * migration 20261225150000_corrected_copy_payment). The fault it cures: a paid
 * invoice credited with a corrected copy booked the client's one payment
 * twice in the cash method's bookkeeping file, and the first could not be
 * taken back.
 *
 *   - the LINK: written with the copy, by a member who may credit, for good;
 *   - ISSUED AS PAID: the copy paid on its own date with that payment, the
 *     original's held where it is — or nothing issued at all;
 *   - THE FILE: the client's money once — nothing more for the same amount,
 *     the difference otherwise, in the kronor it was booked at;
 *   - MARK AS PAID with it: the rest's day, or none to ask for — as the member
 *     was shown it, or not at all;
 *   - A PAYMENT THAT CANNOT BE COUNTED (another currency or company, or behind
 *     a copy nobody marked paid): named all the same, and booked once;
 *   - THE WAYS BACK: the copy first, then the original, which stays credited;
 *     a mark that says something else on the same day is booked anew;
 *   - the DATABASE's own refusals, and two members at once.
 *
 * Tenant slug prefix `copypay-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

vi.setConfig({ testTimeout: 120_000 });

let f: Awaited<ReturnType<typeof setupTenant>>;
let se: string;
let other: string;
/** The workspace's today — every invoice here is issued on it. */
let T: string;
const run = randomUUID().slice(0, 8);

const ctxOf = (memberId: string) => ({ tenantId: f.tenantId, actor: actorFor(memberId) });
const owner = () => ctxOf(f.seats.owner.memberId);
const admin = () => ctxOf(f.seats.admin.memberId);
const manager = () => ctxOf(f.seats.manager.memberId);

/** "ok" or the deterministic reason/code a call was refused with. */
const outcome = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof AuthzError) return e.reason;
    if (e instanceof DomainError) return e.code;
    throw e;
  }
};

/**
 * What refused a raw write, from the error's META and never its message:
 * outside production Prisma prints the caller's own source lines in the
 * message, so an expected token on the next line would match itself.
 */
const metaOf = (e: unknown): string => JSON.stringify((e as { meta?: unknown })?.meta ?? {});
const rolledBack = (e: unknown): boolean => e instanceof Error && e.message === "ROLLBACK_OK";

/** "ok", or which of the database's tokens / constraints refused a raw write (rolled back: "ok" too). */
const TOKENS = [
  "INVOICE_EXPORT_ENTRY_GUARD",
  "INVOICE_NOT_DRAFT",
  "INVOICE_GUARD",
  "invoice_tenant_id_client_id_corrects_invoice_id_key",
  "invoice_tenant_id_client_id_corrects_invoice_id_fkey",
] as const;
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (rolledBack(e)) return "ok";
    const meta = metaOf(e);
    return TOKENS.find((t) => meta.includes(t)) ?? `unexpected: ${String(e).slice(0, 200)} ${meta.slice(0, 300)}`;
  }
};
/** A guard's own sentence — which rule refused, not only that one did. */
const says = async (p: Promise<unknown>, sentence: string): Promise<boolean> => {
  try {
    await p;
    return false;
  } catch (e) {
    return metaOf(e).includes(sentence);
  }
};

const asMember = <T>(memberId: string, fn: (tx: TenantDb) => Promise<T>) => withTenant(f.tenantId, { type: "member", id: memberId }, fn);
const asAdmin = <T>(fn: (tx: TenantDb) => Promise<T>) => asMember(f.seats.admin.memberId, fn);
const row = (id: string) => f.platform.invoice.findUniqueOrThrow({ where: { id } });
const isoOf = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const paidState = async (id: string) => {
  const r = await row(id);
  return { status: r.status, paidOn: isoOf(r.paidOn), withOriginal: r.paidWithOriginal };
};

type Line = readonly [price: string, rate?: string];

async function draftOf(lines: readonly Line[], opts: { readonly clientId?: string; readonly currency?: string; readonly reverse?: boolean } = {}): Promise<string> {
  const id = await createDraft(manager(), { clientId: opts.clientId ?? se });
  if (opts.reverse) await setDraftVatProfile(manager(), id, "EU_REVERSE_CHARGE");
  await updateDraftDetails(manager(), id, { currency: opts.currency ?? "SEK" });
  for (const [price, rate] of lines) {
    const line = await addLine(manager(), id, { description: `Work at ${price}` });
    await updateLine(manager(), id, line, { unitPrice: price, ...(rate ? { vatRate: rate } : {}) });
  }
  return id;
}

/** An issued invoice, marked paid `daysAgo` days ago. */
async function paidInvoice(lines: readonly Line[], daysAgo = 3): Promise<string> {
  const id = await draftOf(lines);
  await issueInvoice(admin(), id);
  await markInvoicePaid(admin(), id, { paidOn: addDays(T, -daysAgo), note: "Bank ref 1" });
  return id;
}

/** Credit an issued invoice in full with its corrected copy; the copy's id. */
async function copyOf(invoiceId: string): Promise<{ copy: string; creditNote: string }> {
  const done = await creditInFull(admin(), invoiceId, { reason: "Wrong reference", correctedCopy: true });
  return { copy: done.copyId!, creditNote: done.creditNoteId };
}

/** The ECB's answer for today, at this rate. */
const ecb = (rate: string) => () => Promise.resolve(`<Cube><Cube time='${T}'><Cube currency='SEK' rate='${rate}'/></Cube></Cube>`);

/** A part credit note, issued: the copy's one line lowered to `price`. */
async function partCredit(invoiceId: string, price: string): Promise<string> {
  const part = await createCreditDraft(admin(), invoiceId, { reason: "Discount after all" });
  const line = await f.platform.invoiceLine.findFirstOrThrow({ where: { invoiceId: part } });
  await updateLine(admin(), part, line.id, { unitPrice: price });
  await issueInvoice(admin(), part);
  return part;
}

/** Change the copy's one line's price. */
async function priceOf(draftId: string, price: string): Promise<void> {
  const line = await f.platform.invoiceLine.findFirstOrThrow({ where: { invoiceId: draftId }, orderBy: { position: "asc" } });
  await updateLine(manager(), draftId, line.id, { unitPrice: price });
}

/** What Mark as paid… said of the payment, as its dialog sends it back: the day it covers the copy on, or null; what is paid back or left to pay. */
const shown = (coveredOn: string | null, sums: { readonly over?: string; readonly left?: string } = {}): ShownPayment => ({ coveredOn, over: "0.00", left: "0.00", ...sums });

type Entry = { event: string; invoiceId: string; bookedOn: string; withOriginal: boolean; rows: string[] | null; text: string | null; remark: unknown; relates: string[]; bookRate: string | null };
const entriesOf = async (exportId: string): Promise<Entry[]> =>
  (await f.platform.invoiceExportEntry.findMany({ where: { tenantId: f.tenantId, exportId }, orderBy: { position: "asc" } })).map((e) => {
    const voucher = e.voucher as { text: string; rows: { account: string; amount: string }[] } | null;
    const detail = e.detail as { remark: unknown; relates: string[]; bookRate?: string };
    return {
      event: e.event,
      invoiceId: e.invoiceId,
      bookedOn: isoOf(e.bookedOn)!,
      withOriginal: e.paidWithOriginal,
      rows: voucher ? voucher.rows.map((r) => `${r.account} ${r.amount}`) : null,
      text: voucher?.text ?? null,
      remark: detail.remark,
      relates: detail.relates,
      bookRate: detail.bookRate ?? null,
    };
  });
/** The next file, and its entries. */
const nextFile = async (): Promise<{ id: string; number: number; entries: Entry[] }> => {
  const made = await createExport(admin());
  return { id: made.id, number: made.number, entries: await entriesOf(made.id) };
};
/** What is in the bank by the books, for these invoices, over every file: the öre of every row to 1930. */
const inTheBank = async (ids: readonly string[]): Promise<number> => {
  const all = await f.platform.invoiceExportEntry.findMany({ where: { tenantId: f.tenantId, invoiceId: { in: [...ids] } } });
  return all
    .flatMap((e) => (e.voucher as { rows: { account: string; amount: string }[] } | null)?.rows ?? [])
    .filter((r) => r.account === "1930")
    .reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
};

const WORDS: ListWords & { readonly sheet: string } = {
  sheet: "Bookkeeping",
  headers: Object.fromEntries(LIST_COLUMNS.map((c) => [c, c])) as ListWords["headers"],
  events: Object.fromEntries(LIST_EVENTS.map((e) => [e, e])) as ListWords["events"],
  invoice: "Invoice",
  creditNote: "Credit note",
  treatments: Object.fromEntries(VAT_PROFILES.map((p) => [p, p])) as ListWords["treatments"],
  remark: (r) => `${r.kind} ${r.day ?? ""} #${r.file ?? ""} ${r.number ?? ""}`,
};

const COMPANY = {
  legalName: `Rättelse ${run} AB`,
  orgNr: "556016-0680",
  vatNumber: "SE556016068001",
  seat: "Stockholm",
  fSkattApproved: true,
  addressLine1: "Storgatan 1",
  postalCode: "111 22",
  city: "Stockholm",
  countryCode: "SE",
};

beforeAll(async () => {
  f = await setupTenant("copypay");
  se = randomUUID();
  other = randomUUID();
  await f.platform.client.createMany({
    data: [
      { id: se, tenantId: f.tenantId, name: "Åkesson Bygg", orgNr: "556677-8899", addressLine1: "Gatan 1", postalCode: "111 22", city: "Stockholm", countryCode: "SE" },
      { id: other, tenantId: f.tenantId, name: "Berlin GmbH", vatNumber: "DE123456789", addressLine1: "Allee 1", postalCode: "10115", city: "Berlin", countryCode: "DE" },
    ],
  });
  await updateCompanyDetails(owner(), COMPANY);
  await updatePaymentDetails(owner(), { bankgiro: "5050-1055" });
  await setFirstInvoiceNumber(owner(), "6001");
  T = todayIn("Europe/Stockholm", new Date());
  // A file holds one financial year, and the payments here are up to three days
  // old: with a year that starts in January the first days of one would split
  // each file in two. It starts in the month of the oldest payment instead.
  await updateBookkeepingSettings(owner(), { method: "CASH", yearStart: String(Number(addDays(T, -3).slice(5, 7))) });
}, 180_000);

afterAll(async () => {
  if (!f) return;
  await f.deleteInvoices();
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.client.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantKey.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
}, 180_000);

describe("the link between a corrected copy and the invoice it corrects", () => {
  it("is written with the copy, shown on both, and there is none without a copy", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    expect((await row(copy)).correctsInvoiceId).toBe(original);
    const number = (await row(original)).displayNumber!;
    const onCopy = await getInvoice(admin(), copy);
    expect(onCopy.corrects).toEqual({
      id: original,
      displayNumber: number,
      payment: { invoiceId: original, displayNumber: number, paidOn: addDays(T, -3), total: 125_000n, covers: true, over: 0n, left: 0n, coveredOn: null },
      earlier: null,
    });
    expect(onCopy.can.countPayment).toBe(true);
    // The manager sees the same facts, and may not act on them.
    const asManager = await getInvoice(manager(), copy);
    expect(asManager.corrects?.payment?.covers).toBe(true);
    expect(asManager.can.countPayment).toBe(false);
    const onOriginal = await getInvoice(admin(), original);
    expect(onOriginal.correctedBy).toEqual({ id: copy, displayNumber: null, paidWithThis: false, credited: false, ahead: null });
    // An invoice credited with its payment still on it can give the payment up.
    expect(onOriginal.can).toMatchObject({ markUnpaid: true, countPayment: false });

    const plain = await paidInvoice([["50"]]);
    await creditInFull(admin(), plain, { reason: "Refunded", correctedCopy: false });
    expect((await getInvoice(admin(), plain)).correctedBy).toBeNull();
    // Never paid: a copy like any other.
    const unpaid = await draftOf([["70"]]);
    await issueInvoice(admin(), unpaid);
    const second = await copyOf(unpaid);
    const detail = await getInvoice(admin(), second.copy);
    expect(detail.corrects).toMatchObject({ id: unpaid, payment: null, earlier: null });
    expect(detail.can).toMatchObject({ countPayment: false, undoEarlier: false });
  });

  it("is a creditor's to write, once per invoice, of an issued invoice of the same client — and never changes", async () => {
    const original = await paidInvoice([["10"]]);
    const { copy } = await copyOf(original);
    const draft = await draftOf([["10"]]);
    const insert = (memberId: string, clientId: string, corrects: string) =>
      asMember(memberId, async (tx) => {
        await tx.$executeRaw`
          INSERT INTO invoice (id, tenant_id, client_id, kind, status, vat_profile, currency, payment_terms_days, corrects_invoice_id, created_by_member_id, updated_at)
          VALUES (${randomUUID()}, ${f.tenantId}, ${clientId}, 'INVOICE', 'DRAFT', 'SE_DOMESTIC', 'SEK', 30, ${corrects}, ${memberId}, now())`;
        throw new Error("ROLLBACK_OK");
      });
    const admins = f.seats.admin.memberId;
    const fresh = await draftOf([["20"]]);
    await issueInvoice(admin(), fresh);
    expect(await refusal(insert(admins, se, fresh))).toBe("ok");
    expect(await says(insert(f.seats.manager.memberId, se, fresh), "only a member who may credit invoices makes a corrected copy")).toBe(true);
    expect(await says(insert(admins, se, draft), "a corrected copy is of an issued invoice")).toBe(true);
    expect(await refusal(insert(admins, se, original))).toBe("invoice_tenant_id_client_id_corrects_invoice_id_key");
    expect(await refusal(insert(admins, other, fresh))).toBe("invoice_tenant_id_client_id_corrects_invoice_id_fkey");
    // For good: neither cleared nor pointed elsewhere, on a draft or an issued one.
    for (const to of [null, fresh]) {
      expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET corrects_invoice_id = ${to} WHERE id = ${copy}`))).toBe("INVOICE_GUARD");
    }
    expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET corrects_invoice_id = ${fresh} WHERE id = ${draft}`))).toBe("INVOICE_GUARD");
    const { copy: done } = await copyOf(await paidInvoice([["15"]]));
    await issueInvoice(admin(), done);
    for (const to of [null, fresh]) {
      expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET corrects_invoice_id = ${to} WHERE id = ${done}`))).toBe("INVOICE_GUARD");
    }
    // The draft copy is deleted like any draft; the original only loses its copy.
    await deleteDraft(admin(), copy);
    expect((await getInvoice(admin(), original)).correctedBy).toBeNull();
    expect(await paidState(original)).toEqual({ status: "CREDITED", paidOn: addDays(T, -3), withOriginal: false });
  });
});

describe("issued as paid", () => {
  it("pays the copy on its own date with that payment, books nothing more, and holds the payment where it is", async () => {
    const original = await paidInvoice([["10000"]]);
    const first = await nextFile();
    expect(first.entries.filter((e) => e.invoiceId === original)).toMatchObject([
      { event: "PAYMENT", bookedOn: addDays(T, -3), withOriginal: false, rows: ["1930 12500.00", "3001 -10000.00", "2611 -2500.00"] },
    ]);
    const { copy, creditNote } = await copyOf(original);
    const issued = await issueInvoice(admin(), copy, { payWithOriginal: true });
    expect(issued.kind).toBe("INVOICE");
    expect(await paidState(copy)).toEqual({ status: "PAID", paidOn: T, withOriginal: true });
    expect(await paidState(original)).toEqual({ status: "CREDITED", paidOn: addDays(T, -3), withOriginal: false });
    const number = (await row(original)).displayNumber;
    const trail = await f.platform.auditEvent.findMany({ where: { tenantId: f.tenantId, targetId: copy }, orderBy: { id: "asc" } });
    expect(trail.map((a) => a.action).slice(-2)).toEqual(["invoice.issued", "invoice.paid"]);
    expect(trail.at(-1)!.metadata).toEqual({ paidOn: T, noted: false, paymentOfInvoiceId: original, paymentOfNumber: number });

    // Both pages say whose payment it is; the original's cannot be taken off now.
    const onCopy = await getInvoice(admin(), copy);
    expect(onCopy).toMatchObject({ paidWithOriginal: true, corrects: { id: original, payment: { paidOn: addDays(T, -3), total: 1_250_000n } } });
    expect(onCopy.can).toMatchObject({ markUnpaid: true, countPayment: false, markPaid: false });
    const onOriginal = await getInvoice(admin(), original);
    expect(onOriginal.correctedBy).toEqual({ id: copy, displayNumber: issued.displayNumber, paidWithThis: true, credited: false, ahead: null });
    expect(onOriginal.can.markUnpaid).toBe(false);
    expect(await outcome(markInvoiceUnpaid(admin(), original))).toBe("INVOICE_PAYMENT_COUNTED");
    expect(await says(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET paid_on = NULL WHERE id = ${original}`), "a payment that counts for the corrected copy stays")).toBe(true);

    const second = await nextFile();
    const of = (id: string) => second.entries.filter((e) => e.invoiceId === id);
    expect(of(original)).toEqual([]);
    expect(of(creditNote)).toMatchObject([
      { event: "CREDIT_NOTED", rows: null, remark: { kind: "countsFor", number: issued.displayNumber, day: addDays(T, -3), file: first.number } },
    ]);
    expect(of(copy)).toMatchObject([
      { event: "PAYMENT", bookedOn: T, withOriginal: true, rows: null, relates: [number], remark: { kind: "paidWith", number, day: addDays(T, -3), file: first.number } },
    ]);
    // The client's money once.
    expect(await inTheBank([original, copy])).toBe(1_250_000);
    // Nothing left to book, and the list prints.
    expect(await outcome(createExport(admin()))).toBe("INVOICE_EXPORT_EMPTY");
    expect((await exportFile(admin(), second.id, "xlsx", WORDS)).bytes.length).toBeGreaterThan(0);
  });

  it("books original, credit and copy in one file, the original's payment first", async () => {
    await outcome(createExport(admin()));
    const original = await paidInvoice([["800"]]);
    const { copy, creditNote } = await copyOf(original);
    await issueInvoice(admin(), copy, { payWithOriginal: true });
    // What a night would send is what books: the client's payment, not the copy's mark, nor the credit note.
    expect(await asAdmin((tx) => pendingForFiles(tx, f.tenantId, new Date()))).toEqual({ count: 1, first: addDays(T, -3), last: addDays(T, -3) });
    const { entries, number } = await nextFile();
    const mine = entries.filter((e) => [original, copy, creditNote].includes(e.invoiceId));
    const at = (id: string) => mine.findIndex((e) => e.invoiceId === id);
    expect(at(original)).toBeLessThan(at(copy));
    expect(mine[at(copy)]).toMatchObject({ withOriginal: true, rows: null, remark: { kind: "paidWith", file: number } });
    expect(mine[at(creditNote)]!.remark).toMatchObject({ kind: "countsFor", file: number });
    expect(await inTheBank([original, copy])).toBe(100_000);
  });

  it("books what differs when the copy comes to less: the rest taken back out of the bank", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    await priceOf(copy, "900");
    expect((await getInvoice(admin(), copy)).corrects?.payment).toMatchObject({ covers: true, total: 125_000n, over: 12_500n, left: 0n });
    const issued = await issueInvoice(admin(), copy, { payWithOriginal: true });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([
      { bookedOn: T, rows: ["1930 -125.00", "3001 100.00", "2611 25.00"], text: `Rättelse betald faktura ${issued.displayNumber} Åkesson Bygg`, remark: { kind: "paidWithDifference" } },
    ]);
    expect(await inTheBank([original, copy])).toBe(112_500);
  });

  it("asks for no refund by hand in a file made between the credit and the copy, whose own file books it", async () => {
    const original = await paidInvoice([["1000"]]);
    const { number: paidFile } = await nextFile();
    const { copy, creditNote } = await copyOf(original);
    const mine = (entries: readonly Entry[]) => entries.filter((e) => [original, copy, creditNote].includes(e.invoiceId));
    // The credit note alone: the payment may still be used for the copy, a draft yet.
    expect(mine((await nextFile()).entries)).toMatchObject([
      { invoiceId: creditNote, event: "CREDIT_NOTED", rows: null, remark: { kind: "afterPaymentCopy", day: addDays(T, -3), file: paidFile } },
    ]);
    await priceOf(copy, "900");
    await issueInvoice(admin(), copy, { payWithOriginal: true });
    const { entries, number: copyFile } = await nextFile();
    expect(mine(entries)).toMatchObject([
      { invoiceId: copy, rows: ["1930 -125.00", "3001 100.00", "2611 25.00"], remark: { kind: "paidWithDifference", day: addDays(T, -3), file: paidFile } },
    ]);
    expect(await inTheBank([original, copy])).toBe(112_500);
    // Credited in part AFTER it was paid so: listed as after its payment, and nothing taken back.
    const part = await partCredit(copy, "100");
    expect((await nextFile()).entries.filter((e) => [copy, part].includes(e.invoiceId))).toMatchObject([
      { invoiceId: part, event: "CREDIT_NOTED", rows: null, remark: { kind: "afterPayment", day: T, file: copyFile } },
    ]);
    expect(await inTheBank([original, copy, part])).toBe(112_500);
  });

  it("issues nothing when the payment does not cover the copy, is gone, or is not asked for by one who may record payments", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    await priceOf(copy, "1200");
    const before = await f.platform.invoiceSeries.findFirstOrThrow({ where: { tenantId: f.tenantId } });
    expect(await outcome(issueInvoice(admin(), copy, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    await priceOf(copy, "1000");
    // The admin without the payment code: may issue, not say it is paid.
    const perm = await f.platform.permission.findFirstOrThrow({ where: { code: "invoice:record_payment" } });
    const grant = { tenantId: f.tenantId, roleId: f.seats.admin.roleId, permissionId: perm.id };
    const { source } = await f.platform.rolePermission.findFirstOrThrow({ where: grant, select: { source: true } });
    await f.platform.rolePermission.updateMany({ where: grant, data: { source: "TENANT_REVOKE" } });
    try {
      expect((await getInvoice(admin(), copy)).can).toMatchObject({ issue: true, countPayment: false });
      expect(await outcome(issueInvoice(admin(), copy, { payWithOriginal: true }))).toBe("FORBIDDEN");
    } finally {
      await f.platform.rolePermission.updateMany({ where: grant, data: { source } });
    }
    // The payment taken off meanwhile.
    await markInvoiceUnpaid(admin(), original);
    expect(await outcome(issueInvoice(admin(), copy, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    // An invoice that corrects none; and a credit note.
    const plain = await draftOf([["10"]]);
    expect(await outcome(issueInvoice(admin(), plain, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    const fresh = await draftOf([["30"]]);
    await issueInvoice(admin(), fresh);
    const part = await createCreditDraft(admin(), fresh, { reason: "Part" });
    expect(await outcome(issueInvoice(admin(), part, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    // Nothing was issued, and only `fresh` took a number.
    expect((await row(copy)).status).toBe("DRAFT");
    expect((await row(plain)).status).toBe("DRAFT");
    const after = await f.platform.invoiceSeries.findFirstOrThrow({ where: { tenantId: f.tenantId } });
    expect(after.nextNumber).toBe(before.nextNumber + 1);
  });

  it("counts no payment made in another currency, or to another company — and says it is there all the same", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    const there = { invoiceId: original, displayNumber: (await row(original)).displayNumber, marked: true, paidOn: addDays(T, -3), total: 125_000n, currency: "SEK", over: 0n, left: 0n };
    const asPaidWithIt = (id: string) =>
      asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET status = 'PAID', paid_on = ${T}::date, paid_with_original = true WHERE id = ${id}`);
    const rule = "a corrected copy is paid with the payment its original still holds";
    await updateDraftDetails(manager(), copy, { currency: "EUR" });
    const inEuro = await getInvoice(admin(), copy);
    expect(inEuro.corrects).toMatchObject({ payment: null, earlier: there });
    expect(inEuro.can).toMatchObject({ countPayment: false, undoEarlier: true });
    await updateDraftDetails(manager(), copy, { currency: "SEK" });
    expect((await getInvoice(admin(), copy)).corrects).toMatchObject({ payment: { covers: true }, earlier: null });
    // Issued in euro: the database's own answer. Kronor and euro are never set against one another.
    const { copy: euro } = await copyOf(await paidInvoice([["1000"]]));
    await updateDraftDetails(manager(), euro, { currency: "EUR" });
    await priceOf(euro, "90");
    await issueInvoice(admin(), euro, { fetchText: ecb("11.0000") });
    expect((await getInvoice(admin(), euro)).corrects).toMatchObject({ payment: null, earlier: { currency: "SEK", over: 0n, left: 0n } });
    expect(await outcome(markInvoicePaid(admin(), euro, { paidOn: T, note: null, withOriginal: shown(T) }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    expect(await says(asPaidWithIt(euro), rule)).toBe(true);

    await updateCompanyDetails(owner(), { orgNr: "556036-0793", vatNumber: "SE556036079301" });
    try {
      expect((await getInvoice(admin(), copy)).corrects).toMatchObject({ payment: null, earlier: there });
      expect(await outcome(issueInvoice(admin(), copy, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
      // Issued by the new company, and the database's own answer.
      await issueInvoice(admin(), copy);
      expect(await outcome(markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(T) }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
      expect(await says(asPaidWithIt(copy), rule)).toBe(true);
    } finally {
      await updateCompanyDetails(owner(), { orgNr: COMPANY.orgNr, vatNumber: COMPANY.vatNumber });
    }
  });

  it("names a payment behind a copy nobody marked paid — taken off there, the money is booked once", async () => {
    const first = await paidInvoice([["1000"]]);
    const { copy: second, creditNote: firstNoted } = await copyOf(first);
    // Issued at more than was paid, so unpaid — and found wrong before the rest arrived.
    await priceOf(second, "1200");
    await issueInvoice(admin(), second);
    const { copy: third, creditNote: secondNoted } = await copyOf(second);
    await priceOf(third, "1000");
    // The first one's payment belongs to no other invoice now, and can be taken off there — which the newest copy's page says, once it is issued.
    const onFirst = await getInvoice(admin(), first);
    expect(onFirst.correctedBy).toMatchObject({ id: second, paidWithThis: false, credited: true, ahead: { invoiceId: third, displayNumber: null } });
    expect(onFirst.can.markUnpaid).toBe(true);
    // The one between holds no payment: nothing to say of it there.
    expect((await getInvoice(admin(), second)).correctedBy).toMatchObject({ id: third, credited: false, ahead: null });
    const there = { invoiceId: first, displayNumber: (await row(first)).displayNumber, marked: true, paidOn: addDays(T, -3), total: 125_000n, currency: "SEK", over: 0n, left: 0n };
    const draft = await getInvoice(admin(), third);
    expect(draft.corrects).toMatchObject({ id: second, payment: null, earlier: there });
    expect(draft.can).toMatchObject({ countPayment: false, undoEarlier: true });
    // The manager reads the same, and may not record payments.
    const asManager = await getInvoice(manager(), third);
    expect(asManager.corrects?.earlier).toEqual(there);
    expect(asManager.can.undoEarlier).toBe(false);
    expect(await outcome(issueInvoice(admin(), third, { payWithOriginal: true }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    await issueInvoice(admin(), third);
    expect((await getInvoice(admin(), third)).corrects?.earlier).toEqual(there);
    expect((await getInvoice(admin(), first)).correctedBy?.ahead).toEqual({ invoiceId: third, displayNumber: (await row(third)).displayNumber });
    expect(await outcome(markInvoicePaid(admin(), third, { paidOn: T, note: null, withOriginal: shown(T) }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    const { entries, number } = await nextFile();
    expect(await inTheBank([first, second, third])).toBe(125_000);
    // The open copy two steps on may still take that payment: no refund is asked for by hand.
    const remarkOf = (id: string) => entries.find((e) => e.invoiceId === id)?.remark;
    expect(remarkOf(firstNoted)).toEqual({ kind: "afterPaymentCopy", day: addDays(T, -3), file: number });
    expect(remarkOf(secondNoted)).toEqual({ kind: "creditedUnpaid" });
    // The way its page gives: unpaid there, then paid here with today's date (in a year that has ended: `year-end.dbtest.ts`).
    await markInvoiceUnpaid(admin(), first);
    expect((await getInvoice(admin(), third)).corrects).toMatchObject({ payment: null, earlier: null });
    expect((await getInvoice(admin(), first)).correctedBy).toMatchObject({ id: second, credited: true, ahead: null });
    await markInvoicePaid(admin(), third, { paidOn: T, note: null });
    await nextFile();
    expect(await inTheBank([first, second, third])).toBe(125_000);
  });

  it("says what that payment comes to beside the copy: what is still to come, or to be paid back", async () => {
    const first = await paidInvoice([["1000"]]);
    const { copy: second } = await copyOf(first);
    await issueInvoice(admin(), second);
    const { copy: third } = await copyOf(second);
    const beside = async () => {
      const earlier = (await getInvoice(admin(), third)).corrects?.earlier;
      return earlier ? { invoiceId: earlier.invoiceId, over: earlier.over, left: earlier.left } : null;
    };
    expect(await beside()).toEqual({ invoiceId: first, over: 0n, left: 0n });
    await priceOf(third, "1300");
    expect(await beside()).toEqual({ invoiceId: first, over: 0n, left: 37_500n });
    // Issued: its own total — less what has been credited on it since.
    await issueInvoice(admin(), third);
    expect(await beside()).toEqual({ invoiceId: first, over: 0n, left: 37_500n });
    await partCredit(third, "500");
    expect(await beside()).toEqual({ invoiceId: first, over: 25_000n, left: 0n });
  });

  it("asks for the first refund by hand once the copy was paid with money of its own: the next copy may use that one only", async () => {
    const first = await paidInvoice([["600"]]);
    const { copy: second, creditNote: firstNoted } = await copyOf(first);
    await issueInvoice(admin(), second);
    await markInvoicePaid(admin(), second, { paidOn: T, note: null });
    const { copy: third, creditNote: secondNoted } = await copyOf(second);
    expect((await getInvoice(admin(), third)).corrects).toMatchObject({ payment: { invoiceId: second }, earlier: null });
    // …so the first one's page sends nobody there: its payment is its own.
    expect((await getInvoice(admin(), first)).correctedBy).toMatchObject({ id: second, paidWithThis: false, credited: true, ahead: null });
    const { entries, number } = await nextFile();
    const remarkOf = (id: string) => entries.find((e) => e.invoiceId === id)?.remark;
    expect(remarkOf(firstNoted)).toEqual({ kind: "afterPayment", day: addDays(T, -3), file: number });
    expect(remarkOf(secondNoted)).toEqual({ kind: "afterPaymentCopy", day: T, file: number });
  });

  it("asks the books for one taken off since, on a day — after the nearest a mark still says, which is the one the page names", async () => {
    const first = await paidInvoice([["700"]]);
    const { copy: second } = await copyOf(first);
    await issueInvoice(admin(), second);
    await markInvoicePaid(admin(), second, { paidOn: T, note: null });
    const { copy: third } = await copyOf(second);
    await issueInvoice(admin(), third);
    await nextFile();
    const behind = (inBooksOn?: string) => asAdmin(async (tx) => (await readEarlierPayments(tx, [third], { inBooksOn })).get(third) ?? null);
    expect(await behind(T)).toMatchObject({ invoiceId: second, marked: true, paidOn: T });
    // Not paid by the day before: the one behind it is what was.
    expect(await behind(addDays(T, -1))).toMatchObject({ invoiceId: first, marked: true, paidOn: addDays(T, -3) });
    // Its mark off, no file since: the books hold it, and the page names the first.
    await markInvoiceUnpaid(admin(), second);
    expect(await behind(T)).toMatchObject({ invoiceId: first, marked: true, paidOn: addDays(T, -3) });
    expect((await getInvoice(admin(), third)).corrects?.earlier?.invoiceId).toBe(first);
    await markInvoiceUnpaid(admin(), first);
    expect(await behind()).toBeNull();
    expect(await behind(T)).toMatchObject({ invoiceId: second, marked: false, paidOn: T });
    expect(await behind(addDays(T, -1))).toMatchObject({ invoiceId: first, marked: false, paidOn: addDays(T, -3) });
    // Taken out by today's file: still there the day before.
    await nextFile();
    expect(await behind(T)).toBeNull();
    expect(await behind(addDays(T, -1))).toMatchObject({ invoiceId: first, marked: false, paidOn: addDays(T, -3) });
  });

  it("puts the difference in the kronor the payment was booked at, whatever the rate on the copy's day", async () => {
    const original = await draftOf([["2000"]], { clientId: other, currency: "EUR", reverse: true });
    await issueInvoice(admin(), original, { fetchText: ecb("11.1940") });
    await markInvoicePaid(admin(), original, { paidOn: T, note: null });
    const { copy } = await copyOf(original);
    await priceOf(copy, "1900");
    await issueInvoice(admin(), copy, { payWithOriginal: true, fetchText: ecb("10.9500") });
    const [o, c] = [await row(original), await row(copy)];
    expect([o.bookRateToSek?.toFixed(4), c.bookRateToSek?.toFixed(4)]).toEqual(["11.1940", "10.9500"]);
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === original)).toMatchObject([{ rows: ["1930 22388.00", "3308 -22388.00"], bookRate: null }]);
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([{ rows: ["1930 -1119.40", "3308 1119.40"], bookRate: "11.194000" }]);
    // Taken back: the same kronor, at the same rate.
    await markInvoiceUnpaid(admin(), copy);
    const undone = (await nextFile()).entries.filter((e) => e.invoiceId === copy);
    expect(undone).toMatchObject([{ event: "PAYMENT_UNDONE", rows: ["1930 1119.40", "3308 -1119.40"], bookRate: "11.194000" }]);
  });
});

describe("marked as paid with it", () => {
  it("takes the day the rest arrived when the copy comes to more, and books only the rest", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    await priceOf(copy, "1200");
    await issueInvoice(admin(), copy);
    const detail = await getInvoice(admin(), copy);
    expect(detail.corrects?.payment).toMatchObject({ covers: false, coveredOn: null, over: 0n, left: 25_000n });
    expect(detail.can).toMatchObject({ markPaid: true, countPayment: true });
    expect(await outcome(markInvoicePaid(admin(), copy, { paidOn: "2999-01-01", note: null, withOriginal: shown(null, { left: "250.00" }) }))).toBe("INVOICE_PAID_ON");
    await markInvoicePaid(admin(), copy, { paidOn: addDays(T, -1), note: "The rest", withOriginal: shown(null, { left: "250.00" }) });
    expect(await paidState(copy)).toEqual({ status: "PAID", paidOn: addDays(T, -1), withOriginal: true });
    const paid = await f.platform.auditEvent.findFirstOrThrow({ where: { tenantId: f.tenantId, targetId: copy, action: "invoice.paid" } });
    expect(paid.metadata).toEqual({ paidOn: addDays(T, -1), noted: true, paymentOfInvoiceId: original, paymentOfNumber: (await row(original)).displayNumber });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([{ bookedOn: addDays(T, -1), rows: ["1930 250.00", "3001 -200.00", "2611 -50.00"], remark: { kind: "paidWithDifference" } }]);
    expect(await inTheBank([original, copy])).toBe(150_000);
  });

  it("files the original's payment first, even when the rest came in the day before it", async () => {
    const original = await paidInvoice([["1000"]], 1);
    const { copy } = await copyOf(original);
    await priceOf(copy, "1200");
    await issueInvoice(admin(), copy);
    await markInvoicePaid(admin(), copy, { paidOn: addDays(T, -2), note: null, withOriginal: shown(null, { left: "250.00" }) });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.event === "PAYMENT" && [original, copy].includes(e.invoiceId)).map((e) => [e.invoiceId, e.bookedOn])).toEqual([
      [original, addDays(T, -1)],
      [copy, addDays(T, -2)],
    ]);
    expect(await inTheBank([original, copy])).toBe(150_000);
  });

  it("asks for no day when it covers the copy: the copy's own date, whatever was sent", async () => {
    const original = await paidInvoice([["400"]]);
    const { copy } = await copyOf(original);
    await issueInvoice(admin(), copy);
    expect((await getInvoice(admin(), copy)).corrects?.payment).toMatchObject({ covers: true, coveredOn: T });
    // …but only the day the member was shown.
    expect(await outcome(markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(addDays(T, -1)) }))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    await markInvoicePaid(admin(), copy, { paidOn: addDays(T, -2), note: null, withOriginal: shown(T) });
    expect(await paidState(copy)).toEqual({ status: "PAID", paidOn: T, withOriginal: true });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([{ rows: null, remark: { kind: "paidWith" } }]);
  });

  it("measures what is left of the copy: a credit note on it brings it down to what was paid", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    await priceOf(copy, "1200");
    await issueInvoice(admin(), copy);
    const part = await partCredit(copy, "200");
    expect((await getInvoice(admin(), copy)).corrects?.payment).toMatchObject({ covers: true, coveredOn: T, left: 0n });
    // A page read before that credit note asked for the day the rest arrived.
    // Taken as "nothing more came in", that money would be in no book: refused.
    expect(await outcome(markInvoicePaid(admin(), copy, { paidOn: addDays(T, -1), note: null, withOriginal: shown(null, { left: "250.00" }) }))).toBe(
      "INVOICE_PAYMENT_NOT_COUNTABLE",
    );
    expect(await paidState(copy)).toEqual({ status: "ISSUED", paidOn: null, withOriginal: false });
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(T) });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([{ rows: null, relates: [(await row(original)).displayNumber, (await row(part)).displayNumber] }]);
    expect(entries.filter((e) => e.invoiceId === part)).toMatchObject([{ event: "CREDIT_NOTED", remark: { kind: "deducted" } }]);
    expect(await inTheBank([original, copy])).toBe(125_000);
  });

  it("refuses what no longer holds of what the dialog said: what is to be paid back, and what is left to pay", async () => {
    // Covered on the same day before and after: only the sum to pay back is new.
    const { copy } = await copyOf(await paidInvoice([["1000"]]));
    await issueInvoice(admin(), copy);
    expect((await getInvoice(admin(), copy)).corrects?.payment).toMatchObject({ covers: true, coveredOn: T, over: 0n });
    await partCredit(copy, "100");
    expect((await getInvoice(admin(), copy)).corrects?.payment).toMatchObject({ covers: true, coveredOn: T, over: 12_500n });
    const mark = (id: string, withOriginal: ShownPayment, paidOn = T) => outcome(markInvoicePaid(admin(), id, { paidOn, note: null, withOriginal }));
    expect(await mark(copy, shown(T))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    expect(await paidState(copy)).toEqual({ status: "ISSUED", paidOn: null, withOriginal: false });
    expect(await mark(copy, shown(T, { over: "125.00" }))).toBe("ok");

    // Not covered before nor after: 250.00 was left to pay, then 125.00.
    const { copy: higher } = await copyOf(await paidInvoice([["1000"]]));
    await priceOf(higher, "1200");
    await issueInvoice(admin(), higher);
    await partCredit(higher, "100");
    expect((await getInvoice(admin(), higher)).corrects?.payment).toMatchObject({ covers: false, coveredOn: null, left: 12_500n });
    expect(await mark(higher, shown(null, { left: "250.00" }), addDays(T, -1))).toBe("INVOICE_PAYMENT_NOT_COUNTABLE");
    expect(await mark(higher, shown(null, { left: "125.00" }), addDays(T, -1))).toBe("ok");
  });

  it("without it, the copy's payment is its own: the client was paid back, and paid again", async () => {
    const original = await paidInvoice([["600"]]);
    const { copy, creditNote } = await copyOf(original);
    await issueInvoice(admin(), copy);
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null });
    expect(await paidState(copy)).toEqual({ status: "PAID", paidOn: T, withOriginal: false });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === copy)).toMatchObject([{ withOriginal: false, rows: ["1930 750.00", "3001 -600.00", "2611 -150.00"], remark: null }]);
    expect(entries.filter((e) => e.invoiceId === creditNote)).toMatchObject([{ remark: { kind: "afterPayment" } }]);
  });
});

describe("the ways back", () => {
  it("a payment marked by mistake comes off an invoice credited since — which stays credited, and is never paid again", async () => {
    const original = await paidInvoice([["500"]]);
    await nextFile();
    await creditInFull(admin(), original, { reason: "Wrong client", correctedCopy: false });
    expect(await outcome(markInvoiceUnpaid(manager(), original))).toBe("FORBIDDEN");
    expect(await outcome(markInvoiceUnpaid(admin(), original))).toBe("ok");
    expect(await paidState(original)).toEqual({ status: "CREDITED", paidOn: null, withOriginal: false });
    expect(await f.platform.invoicePaymentNote.count({ where: { invoiceId: original } })).toBe(0);
    const undone = await f.platform.auditEvent.findFirstOrThrow({ where: { tenantId: f.tenantId, targetId: original, action: "invoice.payment_undone" } });
    expect(undone.metadata).toEqual({ paidOn: addDays(T, -3), noted: true, credited: true });
    expect(await outcome(markInvoiceUnpaid(admin(), original))).toBe("INVOICE_NOT_PAID");
    expect(await outcome(markInvoicePaid(admin(), original, { paidOn: T, note: null }))).toBe("INVOICE_NOT_PAYABLE");
    expect((await getInvoice(admin(), original)).can).toMatchObject({ markPaid: false, markUnpaid: false });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === original)).toMatchObject([{ event: "PAYMENT_UNDONE", rows: ["1930 -625.00", "3001 500.00", "2611 125.00"] }]);
    expect(await inTheBank([original])).toBe(0);
  });

  it("the same day marked again with the other say is reversed and booked anew", async () => {
    const original = await paidInvoice([["1000"]]);
    const { copy } = await copyOf(original);
    await priceOf(copy, "900");
    await issueInvoice(admin(), copy, { payWithOriginal: true });
    await nextFile();
    // Taken back and marked again the same: nothing new.
    await markInvoiceUnpaid(admin(), copy);
    expect(await paidState(copy)).toEqual({ status: "ISSUED", paidOn: null, withOriginal: false });
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(T, { over: "125.00" }) });
    expect(await outcome(createExport(admin()))).toBe("INVOICE_EXPORT_EMPTY");
    // The same day, but new money: the difference reversed, the payment booked in full.
    await markInvoiceUnpaid(admin(), copy);
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null });
    const own = (await nextFile()).entries.filter((e) => e.invoiceId === copy);
    expect(own).toMatchObject([
      { event: "PAYMENT_UNDONE", withOriginal: false, rows: ["1930 125.00", "3001 -100.00", "2611 -25.00"] },
      { event: "PAYMENT", withOriginal: false, rows: ["1930 1125.00", "3001 -900.00", "2611 -225.00"] },
    ]);
    // …and back again.
    await markInvoiceUnpaid(admin(), copy);
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(T, { over: "125.00" }) });
    const back = (await nextFile()).entries.filter((e) => e.invoiceId === copy);
    expect(back.map((e) => [e.event, e.withOriginal])).toEqual([["PAYMENT_UNDONE", false], ["PAYMENT", true]]);
    expect(await inTheBank([original, copy])).toBe(112_500);
  });

  it("follows a copy of a copy to the one payment, and is undone from the last one back", async () => {
    const first = await paidInvoice([["2000"]]);
    const { copy: second } = await copyOf(first);
    await issueInvoice(admin(), second, { payWithOriginal: true });
    const { copy: third } = await copyOf(second);
    expect((await getInvoice(admin(), third)).corrects).toMatchObject({ id: second, payment: { invoiceId: second, paidOn: T, covers: true } });
    // The first one's payment is the second's, credited though that one is: it comes off there first.
    const onFirst = await getInvoice(admin(), first);
    expect(onFirst.correctedBy).toMatchObject({ id: second, paidWithThis: true, credited: true, ahead: null });
    expect(onFirst.can.markUnpaid).toBe(false);
    await priceOf(third, "1800");
    await issueInvoice(admin(), third, { payWithOriginal: true });
    const { entries } = await nextFile();
    expect(entries.filter((e) => e.invoiceId === second)).toMatchObject([{ event: "PAYMENT", rows: null, relates: [(await row(first)).displayNumber] }]);
    expect(entries.filter((e) => e.invoiceId === third)).toMatchObject([{ rows: ["1930 -250.00", "3001 200.00", "2611 50.00"], relates: [(await row(second)).displayNumber] }]);
    expect(await inTheBank([first, second, third])).toBe(225_000);

    expect(await outcome(markInvoiceUnpaid(admin(), first))).toBe("INVOICE_PAYMENT_COUNTED");
    expect(await outcome(markInvoiceUnpaid(admin(), second))).toBe("INVOICE_PAYMENT_COUNTED");
    await markInvoiceUnpaid(admin(), third);
    await markInvoiceUnpaid(admin(), second);
    expect(await paidState(second)).toEqual({ status: "CREDITED", paidOn: null, withOriginal: false });
    await markInvoiceUnpaid(admin(), first);
    await nextFile();
    expect(await inTheBank([first, second, third])).toBe(0);
  });
});

describe("the database's own rules (raw writes)", () => {
  it("says whose payment it is only with the move to paid, and takes it back only with the payment", async () => {
    const original = await paidInvoice([["300"]]);
    const { copy } = await copyOf(original);
    await issueInvoice(admin(), copy);
    const set = (sql: (tx: TenantDb) => Promise<unknown>) => refusal(asAdmin(async (tx) => { await sql(tx); throw new Error("ROLLBACK_OK"); }));
    // On an unpaid one, alone.
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET paid_with_original = true WHERE id = ${copy}`)).toBe("INVOICE_GUARD");
    // With the move: fine — for a copy whose original holds one.
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET status = 'PAID', paid_on = ${T}::date, paid_with_original = true WHERE id = ${copy}`)).toBe("ok");
    // On an ordinary invoice, which corrects nothing.
    const plain = await draftOf([["10"]]);
    await issueInvoice(admin(), plain);
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET status = 'PAID', paid_on = ${T}::date, paid_with_original = true WHERE id = ${plain}`)).toBe("INVOICE_GUARD");
    // Paid on its own: not turned into the original's afterwards, nor the other way.
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null });
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET paid_with_original = true WHERE id = ${copy}`)).toBe("INVOICE_GUARD");
    await markInvoiceUnpaid(admin(), copy);
    await markInvoicePaid(admin(), copy, { paidOn: T, note: null, withOriginal: shown(T) });
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET paid_with_original = false WHERE id = ${copy}`)).toBe("INVOICE_GUARD");
    expect(await set((tx) => tx.$executeRaw`UPDATE invoice SET status = 'ISSUED', paid_on = NULL, paid_with_original = false WHERE id = ${copy}`)).toBe("ok");
    // Once the original has given its payment up, there is nothing to count.
    await markInvoiceUnpaid(admin(), copy);
    await markInvoiceUnpaid(admin(), original);
    expect(await says(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET status = 'PAID', paid_on = ${T}::date, paid_with_original = true WHERE id = ${copy}`), "INVOICE_GUARD")).toBe(true);
  });

  it("takes a payment off a credited invoice for a member who may record payments only, and changes nothing else about it", async () => {
    const original = await paidInvoice([["40"]]);
    await creditInFull(admin(), original, { reason: "Refunded", correctedCopy: false });
    const clear = (tx: TenantDb) => tx.$executeRaw`UPDATE invoice SET paid_on = NULL WHERE id = ${original}`;
    expect(await says(asMember(f.seats.manager.memberId, clear), "only a member who may record payments takes one off")).toBe(true);
    expect(await says(withTenant(f.tenantId, { type: "system" }, clear), "only a member who may record payments takes one off")).toBe(true);
    // Another day, or back to paid: never.
    expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET paid_on = ${addDays(T, -1)}::date WHERE id = ${original}`))).toBe("INVOICE_GUARD");
    expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET status = 'PAID' WHERE id = ${original}`))).toBe("INVOICE_GUARD");
    await markInvoiceUnpaid(admin(), original);
    expect(await refusal(asAdmin((tx) => tx.$executeRaw`UPDATE invoice SET paid_on = ${T}::date WHERE id = ${original}`))).toBe("INVOICE_GUARD");
  });

  it("books a payment as its mark says, and one counted from the original only once that one is booked", async () => {
    // Everything filed first, so only this test's invoices are open.
    await outcome(createExport(admin()));
    const original = await paidInvoice([["100"]]);
    const { copy } = await copyOf(original);
    await issueInvoice(admin(), copy, { payWithOriginal: true });
    const inFile = (fn: (tx: TenantDb, exportId: string) => Promise<unknown>) =>
      refusal(
        asAdmin(async (tx) => {
          const made = await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO invoice_export (id, tenant_id, number, method, series, made_on, created_by_member_id)
            VALUES (${randomUUID()}, ${f.tenantId}, 1, 'CASH', 'F', ${T}::date, ${f.seats.admin.memberId}) RETURNING id`;
          await fn(tx, made[0]!.id);
          throw new Error("ROLLBACK_OK");
        }),
      );
    const entry = (tx: TenantDb, exportId: string, invoiceId: string, on: string, withOriginal: boolean, event = "PAYMENT") =>
      tx.$executeRaw`INSERT INTO invoice_export_entry (id, tenant_id, export_id, invoice_id, position, event, booked_on, paid_with_original, detail)
                     VALUES (${randomUUID()}, ${f.tenantId}, ${exportId}, ${invoiceId}, ${Math.floor(Math.random() * 1_000_000)}, ${event}::invoice_export_event, ${on}::date, ${withOriginal}, '{}'::jsonb)`;
    const paidOn = addDays(T, -3);
    // The copy before the original's payment; then after it.
    expect(await inFile((tx, x) => entry(tx, x, copy, T, true))).toBe("INVOICE_EXPORT_ENTRY_GUARD");
    expect(await inFile(async (tx, x) => { await entry(tx, x, original, paidOn, false); await entry(tx, x, copy, T, true); })).toBe("ok");
    // As the mark says, on either.
    expect(await inFile(async (tx, x) => { await entry(tx, x, original, paidOn, false); await entry(tx, x, copy, T, false); })).toBe("INVOICE_EXPORT_ENTRY_GUARD");
    expect(await inFile((tx, x) => entry(tx, x, original, paidOn, true))).toBe("INVOICE_EXPORT_ENTRY_GUARD");
    // The real file takes both.
    await nextFile();
    expect(await inTheBank([original, copy])).toBe(12_500);
  });
});

describe("two members at once", () => {
  // Each order on its own is above (INVOICE_PAYMENT_COUNTED; NOT_COUNTABLE): here
  // the two meet, and whichever is first the other is refused — which one is not
  // the test's to say.
  it("the payment is counted for the copy or taken off the original — never both", async () => {
    for (let i = 0; i < 4; i++) {
      const original = await paidInvoice([["100"]]);
      const { copy } = await copyOf(original);
      const [issued, undone] = await Promise.all([
        outcome(issueInvoice(admin(), copy, { payWithOriginal: true })),
        outcome(markInvoiceUnpaid(owner(), original)),
      ]);
      const o = await paidState(original);
      const c = await paidState(copy);
      if (issued === "ok") {
        expect(undone).toBe("INVOICE_PAYMENT_COUNTED");
        expect([o.paidOn, c.status, c.withOriginal]).toEqual([addDays(T, -3), "PAID", true]);
      } else {
        expect([issued, undone]).toEqual(["INVOICE_PAYMENT_NOT_COUNTABLE", "ok"]);
        expect([o.paidOn, c.status, c.withOriginal]).toEqual([null, "DRAFT", false]);
      }
    }
  });
});

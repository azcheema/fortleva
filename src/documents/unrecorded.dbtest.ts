import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { generateTenantExport } from "@/export/service";
import { setupTenant } from "@/members/dbtest-fixture";
import { readContract, startContract, updateContractDraft } from "@/modules/contracts/drafts";
import { ensureContractPdf } from "@/modules/contracts/pdf-store";
import { sendContract } from "@/modules/contracts/send";
import { commitContractUpload, presignContractUpload } from "@/modules/contracts/uploads";
import { addLine, createDraft, updateLine } from "@/modules/invoicing/drafts";
import { issueInvoice } from "@/modules/invoicing/issue";
import { ensureInvoicePdf } from "@/modules/invoicing/pdf-store";
import { updateCompanyDetails, updatePaymentDetails } from "@/modules/invoicing/seller";
import { setFirstInvoiceNumber } from "@/modules/invoicing/series";
import { LocalDiskTransport, setStorage } from "@/storage";

import { fileMadeReport } from "./made-reports";
import { standsAfterAll } from "./unrecorded";

/**
 * A FILE THAT IS STORED BEFORE IT IS RECORDED, AND A RECORD THAT THROWS (slice
 * 146), against the real schema. The bytes go when nothing was recorded; they stay
 * when the record stands and only the database's answer was lost, and when nobody
 * can say. Through every file that Fortleva writes itself.
 *
 * Tenant slug prefix `unrec-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

/** What becomes of the next transactions, one after the other: refused at once, done and their answer lost, or a COMMIT they came too early for. */
type Fate = "down" | "answer lost" | "too early";
const { line } = vi.hoisted(() => ({ line: { next: [] as Fate[] } }));
vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  const withTenant = (async (...args: Parameters<typeof real.withTenant>) => {
    const next = line.next.shift();
    if (next === "down") throw new Error("the connection is gone");
    const answer = await real.withTenant(...args);
    if (next === "answer lost") throw new Error("the answer was lost");
    return next === "too early" ? null : answer;
  }) as typeof real.withTenant;
  return { ...real, withTenant };
});

const NOW = new Date("2026-09-03T10:00:00Z");
const SYSTEM = { type: "system" } as const;

let f: Awaited<ReturnType<typeof setupTenant>>;
let storage: LocalDiskTransport;
const storageDir = mkdtempSync(join(tmpdir(), "fortleva-unrec-"));
const clientId = randomUUID();
const contactId = randomUUID();
const owner = () => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });

beforeAll(async () => {
  storage = new LocalDiskTransport(storageDir);
  setStorage(storage);
  f = await setupTenant("unrec");
  const address = { addressLine1: "Storgatan 1", postalCode: "111 22", city: "Stockholm", countryCode: "SE" };
  await f.platform.client.create({ data: { id: clientId, tenantId: f.tenantId, name: "Acme", orgNr: "556677-8899", ...address } });
  await f.platform.contact.create({
    data: {
      id: contactId,
      tenantId: f.tenantId,
      clientId,
      name: "Ada",
      email: `unrec-${f.tenantId}@test.invalid`,
      portalProfile: "CONTACT_PRIMARY",
      portalStatus: "ACTIVE",
      invitedAt: new Date("2026-09-01T09:00:00Z"),
      emailVerified: true,
    },
  });
  await updateCompanyDetails(owner(), { legalName: "Unrec Konsult AB", orgNr: "556016-0680", vatNumber: "SE556016068001", seat: "Stockholm", fSkattApproved: true, ...address });
  await updatePaymentDetails(owner(), { bankgiro: "5050-1055" });
  await setFirstInvoiceNumber(owner(), "1001");
}, 120_000);

// A workspace has two exports in 24 hours (slice 144): those made here were yesterday's.
afterEach(async () => {
  await f.platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.updateMany({ where: { tenantId: f.tenantId, action: "export.generated" }, data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });
  });
});

afterAll(async () => {
  line.next = [];
  setStorage(null);
  rmSync(storageDir, { recursive: true, force: true });
  if (!f) return;
  await f.deleteInvoices(); // the contracts and both kinds' files too
  await f.platform.fileVersion.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.document.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.fileObject.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.notification.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.contact.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.client.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.tenantKey.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
}, 120_000);

/** One kind of file: what stands before it is made, its making (an id of what was made), and the same id as the record that names the file has it. */
type Kind = {
  readonly before?: () => Promise<string>;
  readonly make: (before: string) => Promise<string>;
  readonly recorded: (r2Key: string) => Promise<string | null>;
};

/** The key of the file that was made last. */
let stored = "";

/** A file of this kind made, with these fates for the transactions from the moment it is stored; what came of it. */
async function making({ before, make, recorded }: Kind, fates: readonly Fate[]) {
  const ready = (await before?.()) ?? "";
  const real = storage.putObject.bind(storage);
  const put = vi.spyOn(storage, "putObject").mockImplementation(async (at, ...rest) => {
    stored = at;
    await real(at, ...rest);
    line.next = [...fates];
  });
  try {
    const made = await make(ready).catch((e: Error) => e.message);
    expect(line.next).toEqual([]);
    return { made, kept: (await storage.head(stored)) !== null, recorded: await recorded(stored) };
  } finally {
    line.next = [];
    put.mockRestore();
  }
}

const documentOf = async (r2Key: string) =>
  (await f.platform.fileVersion.findFirst({ where: { fileObject: { r2Key } }, select: { documentId: true } }))?.documentId ?? null;

const KINDS: readonly (readonly [string, Kind])[] = [
  ["an export", { make: async () => (await generateTenantExport(owner())).documentId, recorded: documentOf }],
  [
    "a monthly report",
    {
      make: async () =>
        (
          await fileMadeReport({
            tenantId: f.tenantId,
            principal: SYSTEM,
            madeBy: null,
            clientId,
            clientName: "Acme",
            agencyName: "Agency",
            month: "2026-08-01",
            locale: "en",
            today: "2026-09-03",
            summary: null,
            comingNext: null,
            projectIds: [randomUUID()],
            contact: { id: contactId, tenantId: f.tenantId, clientId, portalProfile: "CONTACT_PRIMARY" },
            content: { month: "2026-08-01", projects: [] },
            now: NOW,
            beforeWrite: async () => undefined,
          })
        ).documentId,
      recorded: documentOf,
    },
  ],
  [
    "an invoice's PDF",
    {
      before: async () => {
        const id = await createDraft(owner(), { clientId });
        const added = await addLine(owner(), id, { description: "Work" });
        await updateLine(owner(), id, added, { unitPrice: "1000" });
        await issueInvoice(owner(), id);
        return id;
      },
      make: async (id) => (await ensureInvoicePdf(owner(), id)).fileObjectId,
      recorded: async (r2Key) => (await f.platform.invoice.findFirst({ where: { pdfFile: { r2Key } }, select: { pdfFileId: true } }))?.pdfFileId ?? null,
    },
  ],
  [
    "a contract as sent",
    {
      before: async () => {
        const { id } = await startContract(owner(), { clientId, templateId: null, title: "Web build", signerContactId: contactId });
        const version = async () => (await readContract(owner(), id)).updatedAt;
        const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Scope: a website." }] }] };
        await updateContractDraft(owner(), id, { body }, await version());
        await sendContract(owner(), id, { seen: (await version()).toISOString(), typedName: "Olle Owner" });
        return id;
      },
      make: async (id) => (await ensureContractPdf(owner(), id, "sent")).fileObjectId,
      recorded: async (r2Key) => (await f.platform.contract.findFirst({ where: { pdfFile: { r2Key } }, select: { pdfFileId: true } }))?.pdfFileId ?? null,
    },
  ],
  [
    "a contract signed elsewhere",
    {
      before: async () => {
        const bytes = new Uint8Array(Buffer.from(`%PDF-1.4 ${randomUUID()}`, "latin1"));
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const file = { fileName: "signed.pdf", contentType: "application/pdf", sizeBytes: bytes.byteLength, sha256 };
        const { fileObjectId } = await presignContractUpload(owner(), { clientId, ...file });
        await storage.putObject(`${f.tenantId}/${fileObjectId}`, bytes);
        return fileObjectId;
      },
      make: async (fileObjectId) => (await commitContractUpload(owner(), { fileObjectId, clientId, title: "On paper", signedOn: "2024-03-01" })).id,
      recorded: async (r2Key) => (await f.platform.contract.findFirst({ where: { signedPdf: { r2Key } }, select: { id: true } }))?.id ?? null,
    },
  ],
];

describe.each(KINDS)("%s", (_, kind) => {
  it("that could not be recorded leaves no bytes behind", async () => {
    expect(await making(kind, ["down"])).toEqual({ made: "the connection is gone", kept: false, recorded: null });
  });

  it("that could not be recorded, and whose bytes the storage will not delete, stands in the log by its key", async () => {
    const lines = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refusing = vi.spyOn(storage, "delete").mockRejectedValue(new Error("Access Denied"));
    try {
      expect(await making(kind, ["down"])).toEqual({ made: "the connection is gone", kept: true, recorded: null });
      expect(lines.mock.calls).toEqual([[`storage: bytes nobody needs any more were not deleted: ${stored} (Error)`]]);
    } finally {
      refusing.mockRestore();
      lines.mockRestore();
    }
  });

  it("whose record stands is made, though the answer was lost", async () => {
    const r = await making(kind, ["answer lost"]);
    expect(r).toEqual({ made: r.recorded, kept: true, recorded: expect.any(String) });
  });

  it("whose record stands only a moment later is made too: nobody answers for a COMMIT still at work", async () => {
    const r = await making(kind, ["answer lost", "too early"]);
    expect(r).toEqual({ made: r.recorded, kept: true, recorded: expect.any(String) });
  });

  it("of which nobody can say whether it stands keeps its bytes, and its maker is told that it failed", async () => {
    expect(await making(kind, ["answer lost", "down"])).toEqual({ made: "the answer was lost", kept: true, recorded: expect.any(String) });
  });
});

it("a record that is not there is looked for again, but not before a moment has passed; one that is there, once", async () => {
  const asked: number[] = [];
  const ask = (answer: string | null) => async () => {
    asked.push(performance.now());
    return answer;
  };
  expect(await standsAfterAll(ask("it stands"))).toBe("it stands");
  expect(asked).toHaveLength(1);
  expect(await standsAfterAll(ask(null))).toBeNull();
  expect(asked).toHaveLength(3);
  expect(asked[2]! - asked[1]!).toBeGreaterThan(900);
});

import { MODEL_CLASSES, tableNameOf } from "@/db/model-registry";
import { normalized } from "@/lib/unicode";

/**
 * Tenant export v0 — the continuity commitment (CONTINUITY_BOX.md,
 * PLAN.md Phase 2 "platform-continuity cheap win #2"). Prisma 7 has no
 * runtime DMMF, so the export census is a checked constant like the
 * model registry: every tenant-scoped model has an entry HERE, and
 * manifest.test.ts fails the build when MODEL_CLASSES gains a model
 * without one (the standing rule from Phase 2 on: every later phase
 * extends the manifest as part of its definition of done).
 *
 * Only what the tenant itself could read leaves: the dump runs inside
 * the tenant-scoped transaction under the requesting member (RLS live),
 * and the columns below are stripped even from that — encrypted
 * ciphertext is useless outside this deployment and the wrapped DEK
 * must never travel with the data it protects.
 */

export const EXPORT_SCHEMA_VERSION = 1 as const;

export type ExportModelSpec = {
  /** Prisma client property name (camelCase model). */
  readonly model: string;
  /** Physical table (the JSONL file is `data/<table>.jsonl`). */
  readonly table: string;
  /** Registry class the model is exported under. */
  readonly cls: "tenantRoot" | "tenant" | "audit";
  /** Columns removed from every row before serialisation. */
  readonly exclude: readonly string[];
};

/** Columns that never leave, per model — reviewed with every phase. */
export const EXPORT_EXCLUDED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  tenant: ["bankgiro", "plusgiro", "iban", "bic", "databaseUrl"],
  tenantKey: ["wrappedDek"],
  // 2T: the COST rate ciphertext is salary-grade personal data (SECURITY.md
  // §9.7.4) — never leaves in an export; the client omits it globally too.
  rateCard: ["amountCiphertext"],
  // 3V: vault ciphertext is useless outside this deployment and would put
  // every secret in one file; plaintext export is its own ✦ act
  // (`credential:export`, slice 95 — `src/modules/vault/export.ts`, a CSV
  // handed to the member and never stored), never a side effect of this one.
  credentialSecret: ["secretCiphertext", "totpSecretCiphertext"],
  credentialVersion: ["secretCiphertext"],
  // 3V slice 90: a share link's token and code HASHES are its live keys
  // (the code's is keyed, but the export is not where to test that); the
  // rest of the row — who, which login, when, opened or not — is the
  // tenant's record and leaves with it.
  credentialShareLink: ["tokenHash", "codeHash"],
  // 3V slice 91: a client's door to their logins — its live code's hash
  // stays here for the reason a share link's does; when and how often the
  // client opened their logins leaves with the tenant's record.
  contactVaultUnlock: ["codeHash"],
  // Phase 5 slice 106: a device's push endpoint is its address at Apple,
  // Google, Mozilla or Microsoft, its keys (ciphertext) are what a push is
  // encrypted for, and the session id names a live sign-in — none of it is the
  // tenant's record. The exporter's own devices' label and dates leave (the
  // export runs as them, and `own_device` shows nobody else's).
  pushSubscription: ["endpoint", "keysCiphertext", "sessionId"],
  // Phase 4 slice 108: an issued invoice's bank details are the tenant's
  // bank-column CIPHERTEXTS, copied at issue — useless outside this deployment,
  // as `tenant.bankgiro` is. The invoice's archived PDF carries them in print,
  // and every INVOICE_PDF is bundled whatever the export's size
  // (`src/export/service.ts`; the design review's medium).
  invoice: ["paymentSnapshot"],
  // Phase 4 slice 114: a connect attempt's OAuth state hash and its PKCE
  // verifier are the keys of a sign-in to Fortnox still in flight (ten
  // minutes at most) — never the tenant's record; who pressed Connect, when
  // and what came of it leave with it (the design review's R15, S12). Nor the
  // org. number of ANOTHER company a mismatch met — a sole trader's is a
  // personnummer, and it is not the tenant's (the security review's nit 7).
  integrationConnectAttempt: ["stateHash", "pkceVerifier", "seenOrgNr"],
};

/**
 * The census: tenant root row, every MODEL_CLASSES.tenant model, and
 * the tenant-visibility audit rows (audit_event is class `audit`; the
 * RLS select policy already hides PLATFORM rows from the tenant tx).
 * Global/auth/catalog models (User, Session, TwoFactor, Permission …)
 * are deliberately NOT tenant data and are not exported.
 */
export const EXPORT_MODELS: readonly ExportModelSpec[] = [
  ...MODEL_CLASSES.tenantRoot.map((model) => spec(model, "tenantRoot")),
  ...MODEL_CLASSES.tenant.map((model) => spec(model, "tenant")),
  ...MODEL_CLASSES.audit.map((model) => spec(model, "audit")),
];

function spec(model: string, cls: ExportModelSpec["cls"]): ExportModelSpec {
  return { model, table: tableNameOf(model), cls, exclude: EXPORT_EXCLUDED_COLUMNS[model] ?? [] };
}

/** Bytes above which file contents are NOT bundled — pointers only. */
export const MAX_BUNDLED_FILE_BYTES = 200 * 1024 * 1024;

export type ManifestModel = {
  name: string;
  table: string;
  rowCount: number;
  /** sha256 of the JSONL bytes at `path`. */
  sha256: string;
  path: string;
  excludedColumns: string[];
};

export type ManifestFile = {
  fileObjectId: string;
  r2Key: string;
  sha256: string;
  sizeBytes: number;
  /** Path inside the zip when the bytes are bundled; absent in pointer mode. */
  path?: string;
};

export type ExportManifest = {
  schemaVersion: typeof EXPORT_SCHEMA_VERSION;
  generatedAt: string;
  tenantId: string;
  models: ManifestModel[];
  files: ManifestFile[];
  /** true ⇒ every listed file's bytes are under files/; false ⇒ pointers only. */
  includesFileBytes: boolean;
  /** Why pointer mode was chosen (present only when includesFileBytes=false). */
  fileBytesOmittedReason?: "over_size_limit";
  totalFileBytes: number;
};

export const dataPathFor = (table: string): string => `data/${table}.jsonl`;

/**
 * Zip-safe file name: opaque id directory + sanitised original name.
 * The name keeps its Unicode — å/ä/ö must round-trip in a Swedish
 * product's continuity archive, and fflate flags non-ASCII entry names
 * UTF-8 (zip GP bit 11). Only what genuinely cannot travel is replaced:
 * path separators and the characters Windows refuses in file names,
 * control characters, and leading/trailing dots or spaces (Windows
 * strips them on extraction; a bare ".." must never survive as a name).
 */
export const filePathFor = (fileObjectId: string, originalFilename: string | null): string => {
  const base = normalized(originalFilename ?? fileObjectId, "NFC")
    .replace(/[<>:"/\\|?*]|\p{Cc}/gu, "_")
    .slice(0, 120)
    .replace(/^[\s.]+|[\s.]+$/g, "");
  return `files/${fileObjectId}/${base || fileObjectId}`;
};

/**
 * JSON replacer for Prisma row values: bigint → decimal string, Bytes →
 * base64; Date/Decimal already serialise via toJSON. Objects (Json
 * columns) pass through.
 */
export const jsonReplacer = (_key: string, value: unknown): unknown => {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  return value;
};

/** One row → one JSONL line, excluded columns dropped first. */
export const serializeRow = (row: Record<string, unknown>, exclude: readonly string[]): string => {
  const copy: Record<string, unknown> = { ...row };
  for (const c of exclude) delete copy[c];
  return JSON.stringify(copy, jsonReplacer);
};

/** Pure: assemble the manifest from per-model and per-file facts. */
export function buildManifest(input: {
  tenantId: string;
  generatedAt: Date;
  models: ManifestModel[];
  files: ManifestFile[];
  includesFileBytes: boolean;
}): ExportManifest {
  const totalFileBytes = input.files.reduce((n, f) => n + f.sizeBytes, 0);
  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt: input.generatedAt.toISOString(),
    tenantId: input.tenantId,
    models: input.models,
    files: input.files,
    includesFileBytes: input.includesFileBytes,
    ...(input.includesFileBytes ? {} : { fileBytesOmittedReason: "over_size_limit" as const }),
    totalFileBytes,
  };
}

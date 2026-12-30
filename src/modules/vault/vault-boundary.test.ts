import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { GUARDED_FACTOR_PATHS, factorMutationVerdict, sessionVerifyVerdict } from "@/auth/factor-policy";

/**
 * THE VAULT'S CIPHERTEXT HAS ONE READER (SECURITY.md §6.3, "Class split +
 * omit": belt two). `src/db/client.ts` omits the three ciphertext columns
 * from every read in the product; a call site gets one back only by
 * NAMING it — `omit: { secretCiphertext: false }`, or a `select` of it,
 * which Prisma also honours over a global omit. So the test is on the
 * NAME: outside the files below, no product source under `src/` may
 * mention a vault ciphertext column at all.
 *
 * Deliberately crude, like `enforcement.test.ts`: a mention in a comment
 * fails too, and that is the right way round — nobody types a column name
 * into another file by accident, and a reviewer should be asked why.
 *
 * THE NAME TEST ALONE WAS NOT ENOUGH (security review, 2026-10-01):
 * `readSecret` decrypts given a transaction and an id, with none of the
 * reveal path's gates, and a raw `SELECT * FROM credential_secret` names
 * no column. So, outside the module, nothing may import its internals
 * (only `@/modules/vault`, the index, whose exports all gate), and
 * nothing outside four allow-listed files may name the secret TABLES.
 * Both checks were tightened by the fix-pass review: an import is
 * RESOLVED against the importing file (`../vault/secret-store` from
 * another module is the same file as `@/modules/vault/secret-store`), and
 * names are matched without regard to case, because Postgres folds an
 * unquoted `CREDENTIAL_SECRET` to the same table.
 *
 * And the module itself never logs (the "log-scrub" half that a static
 * scan can carry; `vault.dbtest.ts` spies on the console through a whole
 * lifecycle for the other half): no `console.` anywhere in it — but ONE
 * admitted line (slice 99): the door's alarm, when its own check fails,
 * logs the error's name and code, pinned by its exact text below.
 */

const SRC = join(process.cwd(), "src");
const COLUMNS = /\b(secretCiphertext|totpSecretCiphertext|secret_ciphertext|totp_secret_ciphertext)\b/i;

/** Files that may name the columns, and why. */
const ALLOWED = new Set([
  "modules/vault/secret-store.ts", // the one reader and writer
  "db/client.ts", // the global omit itself
  "export/manifest.ts", // the export's excluded columns
]);

/** The secret tables, by every spelling a reader or raw SQL would use. */
const TABLES = /\b(credential_secrets?|credential_versions?|credentialSecrets?|credentialVersions?)\b/i;

/** Infrastructure that must list every model, and so names these. */
const TABLES_ALLOWED = new Set([
  "modules/vault/secret-store.ts",
  "db/client.ts", // the global omit
  "db/model-registry.ts", // the census
  "export/manifest.ts", // the export's excluded columns
]);

/** Every module specifier in a file: static, re-export, dynamic, require. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'`]([^"'`]+)["'`]/gm;

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "generated" ? [] : walk(full);
    return /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(name) ? [full] : [];
  });

const rel = (file: string) => relative(SRC, file).split(sep).join("/");
const isTest = (path: string) => /\.(test|dbtest)\.tsx?$/.test(path);

/**
 * Where a specifier in `fromFile` lands, as a path under `src/` without an
 * extension — or null for a package. `@/x` is `src/x`; a relative one is
 * resolved against the importing file's directory.
 */
function resolveSpecifier(fromFile: string, spec: string): string | null {
  let abs: string;
  if (spec.startsWith("@/")) abs = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) abs = resolve(dirname(fromFile), spec);
  else return null;
  return rel(abs).replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
}

/** A vault file other than the index (`modules/vault` or `modules/vault/index`). */
const isVaultInternal = (target: string | null): boolean =>
  target !== null && target.startsWith("modules/vault/") && target !== "modules/vault/index";

const importsOf = (file: string, text: string): (string | null)[] =>
  [...text.matchAll(SPECIFIER)].map((m) => resolveSpecifier(file, m[1]!));

describe("vault ciphertext boundary", () => {
  const files = walk(SRC).filter((f) => !isTest(rel(f)));

  it("no product file outside the allow-list names a vault ciphertext column", () => {
    const offenders = files.filter((f) => !ALLOWED.has(rel(f)) && COLUMNS.test(readFileSync(f, "utf8"))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("every allow-listed file exists and still names a column (the list is not stale)", () => {
    for (const path of ALLOWED) {
      expect(COLUMNS.test(readFileSync(join(SRC, path), "utf8")), path).toBe(true);
    }
  });

  it("nothing outside the vault module imports its internals — the index only", () => {
    const outside = files.filter((f) => !rel(f).startsWith("modules/vault/"));
    const offenders = outside.filter((f) => importsOf(f, readFileSync(f, "utf8")).some(isVaultInternal)).map(rel);
    expect(offenders).toEqual([]);
  });

  it("the secret tables are named only by the secret store and three infrastructure files", () => {
    const offenders = files.filter((f) => !TABLES_ALLOWED.has(rel(f)) && TABLES.test(readFileSync(f, "utf8"))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("the boundary patterns bite (controls)", () => {
    const fromWork = join(SRC, "modules", "work", "x.ts");
    const fromModules = join(SRC, "modules", "x.ts");
    const fromApp = join(SRC, "app", "(tenant)", "page.tsx");
    const internal = (file: string, code: string) => importsOf(file, code).some(isVaultInternal);
    expect(internal(fromApp, `import { readSecret } from "@/modules/vault/secret-store";`)).toBe(true);
    expect(internal(fromWork, `import { readSecret } from "../vault/secret-store";`)).toBe(true);
    expect(internal(fromModules, `export * from "./vault/budget";`)).toBe(true);
    expect(internal(fromApp, `const m = await import("@/modules/vault/secret-store");`)).toBe(true);
    expect(internal(fromApp, `import "@/modules/vault/totp";`)).toBe(true);
    expect(internal(fromApp, `import { revealCredentialField } from "@/modules/vault";`)).toBe(false);
    expect(internal(fromWork, `import { x } from "../vault";`)).toBe(false);
    expect(internal(fromWork, `import { x } from "../vault/index";`)).toBe(false);
    // …and the tripwire's own test sees an import of the INDEX as reaching the vault.
    expect(importsOf(fromApp, `import { revealCredentialField } from "@/modules/vault";`)).toEqual(["modules/vault"]);
    expect(TABLES.test("SELECT * FROM credential_secret")).toBe(true);
    expect(TABLES.test("SELECT * FROM CREDENTIAL_SECRET")).toBe(true);
    expect(TABLES.test("tx.credentialVersion.findMany()")).toBe(true);
    expect(TABLES.test("replaceCredentialSecret(ctx)")).toBe(false);
    expect(TABLES.test("include: { credentialSecrets: true }")).toBe(true);
    expect(COLUMNS.test("SELECT SECRET_CIPHERTEXT FROM x")).toBe(true);
  });

  it("the index exports only the gated services — never the store, the budget, the scope, the raw TOTP or the bare door", () => {
    // `assets` and `asset-fields` (slice 87) touch no secret: the registry's
    // services gate on `asset:*` themselves, and `asset-fields` is pure.
    // `expirations` (slice 88) reads logins as a COUNT per client only (C54)
    // and never the secret tables. The renewal reminders (slice 89):
    // `reminder-bands` is pure; `reminders` runs as SYSTEM over metadata
    // only — a login's id, anchor and expiry, never its secret — and names
    // no login in anything it writes (C56); `reminder-subjects` reads names
    // under the READER's principal on all four gates and the anchor rule,
    // and refuses logins under impersonation as the door does. Share links
    // (slice 90): `share-links` gates every verb on the door, `credential:
    // share` ✦ and the anchor rule; `share-open` takes a TOKEN and nothing
    // else that names a tenant — its callers are pinned below. The client
    // side (slice 91): `visibility` gates both verbs on the door and
    // `credential:change_visibility` ✦; `portal` reads under the CONTACT's
    // principal, names and field NAMES only; `portal-writes` is the portal's
    // broker — the contact's own proof first, then SYSTEM with every term
    // restated, the secret one field per audited look — and its callers are
    // pinned below too. The sealed layer (slice 92): `seal` gates sealing on
    // the door and `credential:edit` (plus `credential:change_visibility`
    // for a shown login) and unsealing on `credential:unseal` ✦; it reads
    // and writes metadata and share links only, never a secret. The client's
    // ask and the wait (slice 93): `sealed-requests` reads and answers an ask
    // on `credential:unseal` and the anchor rule (an approval with a fresh
    // factor, a denial with the factor set aside, C61 (b)), never a secret,
    // and tells the client's first page which asks still want an answer, to
    // the same readers (`sealedAsksToAnswer`, slice 158);
    // `sealed-portal-writes` is the portal's broker for it — the contact's
    // own proof first, then SYSTEM with the standing restated, the secret
    // one field per audited look while an ask has the layer open — and its
    // callers are pinned below; `sealed-reminders` is the daily job's
    // per-tenant body (pinned below); `sealed-rules` is figures. Offboarding
    // flags (slice 94): `offboarding` takes a transaction and is gated by its
    // ONE caller's `member:remove` (pinned below); it writes a flag and its
    // audit rows, and reads the audit trail and ids — never a secret. The
    // export (slice 95): `export` gates the file on the door, `credential:
    // export` ✦ AND `credential:reveal` ✦, a factor this minute, the
    // member's reveal key and the anchor rule, writes one audit row per
    // login and mails the holders; its history read gates on the door, the
    // code and a tenant-wide scope; `export-csv` is a pure formatter. Portal
    // submission (slice 96, C64): `submission-portal-writes` is the portal's
    // broker for a login a client hands over — the contact's own proof first,
    // then SYSTEM with the standing restated; it WRITES a secret (encrypted,
    // through the store) and never reads one; its callers are pinned below.
    // `submission-subjects` names the CLIENT in the reader's inbox under
    // their own principal, `credential:view` and the anchor rule, never a
    // login and never under impersonation. Search (slice 97, C65):
    // `search` answers WHETHER a member's search may include logins — the
    // door's verdict as open / locked / closed, which opens nothing — and
    // names logins for search hits only after entering the door itself,
    // by the anchor rule on the live row: names and places, never a secret.
    // The clean-up (slice 99, C67): `retention` is the retention job's
    // per-tenant body — SYSTEM, ungated, so its callers are pinned below; it
    // deletes and erases, and reads no secret. `door-alarm-subjects` names the
    // door's alarm in the reader's inbox (a person and their client, the
    // client card's rule under `client:view`) — never a login. The alarm
    // itself (`door-alarm`) came on the index with slice 159, for the one other
    // place that asks a client's person for their password (a contract's
    // signature): it runs as SYSTEM, ungated, so its callers are pinned below.
    // `mail-stands` (slice 146) says whether a mail's words are still true: ids
    // in, some of the same ids out, ungated, so its caller is pinned below.
    const index = join(SRC, "modules", "vault", "index.ts");
    const targets = importsOf(index, readFileSync(index, "utf8"));
    expect(targets.sort()).toEqual([
      // `ask-subjects` names a declined ask in the inbox (the client, never
      // what was asked) and `asks` is the team's side of asking a client for
      // a login (slice 98, C66): every verb through the door, metadata only.
      // One count is read outside it (`openLoginAsks`, slice 158), for the
      // first page of a project and of a client: two numbers and never a
      // name, behind `credential:view` and the anchor rule, never under
      // impersonation, as `expirations` counts them (C54).
      "modules/vault/ask-subjects",
      "modules/vault/asks",
      "modules/vault/asset-fields",
      "modules/vault/assets",
      "modules/vault/ctx",
      "modules/vault/door",
      "modules/vault/door-alarm",
      "modules/vault/door-alarm-subjects",
      "modules/vault/expirations",
      "modules/vault/export",
      "modules/vault/export-csv",
      "modules/vault/fields",
      "modules/vault/items",
      "modules/vault/mail-stands",
      "modules/vault/offboarding",
      "modules/vault/portal",
      "modules/vault/portal-writes",
      "modules/vault/reminder-bands",
      "modules/vault/reminder-subjects",
      "modules/vault/reminders",
      "modules/vault/retention",
      "modules/vault/reveal",
      "modules/vault/seal",
      "modules/vault/sealed-portal-writes",
      "modules/vault/sealed-reminders",
      "modules/vault/sealed-requests",
      "modules/vault/sealed-rules",
      "modules/vault/search",
      "modules/vault/share-links",
      "modules/vault/share-open",
      "modules/vault/submission-portal-writes",
      "modules/vault/submission-subjects",
      "modules/vault/visibility",
    ]);
    // door is re-exported for `openVault` and its types only — never `enterVault`,
    // which answers a window without a verb behind it.
    expect(readFileSync(index, "utf8")).toMatch(/export \{ openVault, type OpenVault, type VaultAbilities \} from "\.\/door";/);
    expect(readFileSync(index, "utf8")).not.toMatch(/\benterVault\b/);
    // ctx is re-exported for its TYPE only.
    expect(readFileSync(index, "utf8")).toMatch(/export type \{ VaultCtx \} from "\.\/ctx";/);
  });

  /**
   * THE ONE UNGATED EXPORT (slice 89's security review). Every other export
   * of the index gates itself; `sendExpirationReminders(tenantId)` runs as
   * SYSTEM for whatever tenant it is handed, with no actor — it is the
   * daily job's per-tenant body, and only the job may call it, with an id
   * the job discovered. A member-plane action reaching it with an id from a
   * form would be a cross-tenant write. So its name may appear in product
   * source only where it is defined, re-exported and called by the job.
   */
  it("only the reminder job calls the reminders' system entry point", () => {
    const allowed = ["modules/vault/reminders.ts", "modules/vault/index.ts", "jobs/expiration-reminders.ts"];
    const callers = files.filter((f) => /\bsendExpirationReminders\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE SECOND UNGATED EXPORT (slice 99, C67): `purgeVaultRetention(tenantId)`
   * runs as SYSTEM for whatever tenant it is handed and DELETES — the bin's
   * logins past their 30 days, share links' records past their 12 months. It
   * is the retention job's per-tenant body; reached from a member-plane action
   * with an id from a form it would erase another workspace's bin. And the
   * store's `eraseSecretsOf` — the one deleter of secrets and versions that is
   * not a cascade — is the retention module's alone.
   */
  it("only the retention job runs the vault's retention, and only retention erases a secret", () => {
    const entry = files.filter((f) => /\bpurgeVaultRetention\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(entry.sort()).toEqual(["jobs/vault-retention.ts", "modules/vault/index.ts", "modules/vault/retention.ts"].sort());
    const erasers = files.filter((f) => /\beraseSecretsOf\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(erasers.sort()).toEqual(["modules/vault/retention.ts", "modules/vault/secret-store.ts"].sort());
  });

  /**
   * WHO DELETES A LOGIN OR A SHARE LINK'S RECORD (slice 99): the retention
   * module, and nothing else in product code — a member's delete is the SOFT
   * one (`deleted_at`), and a link otherwise only ever dies by its own
   * columns. The database says the same (`credential_item_delete_guard`,
   * `credential_share_link_delete_guard`, migration 20261007220000); this is
   * the reviewable half — a new deleter fails here before it reaches a guard.
   */
  it("only the retention module deletes a login or a share link's record", () => {
    const DELETES =
      /\b(credentialItem|credentialShareLink)\s*\.\s*(delete|deleteMany)\s*\(|\bDELETE\s+FROM\s+"?(credential_item|credential_share_link)\b/i;
    const deleters = files.filter((f) => DELETES.test(readFileSync(f, "utf8"))).map(rel);
    expect(deleters).toEqual(["modules/vault/retention.ts"]);
    // Controls: the pattern bites on each spelling, and not on a soft delete.
    expect(DELETES.test("tx.credentialItem.deleteMany({ where })")).toBe(true);
    expect(DELETES.test("tx.credentialShareLink.delete({ where })")).toBe(true);
    expect(DELETES.test("DELETE FROM credential_share_link WHERE")).toBe(true);
    expect(DELETES.test('DELETE FROM "credential_item" WHERE')).toBe(true);
    expect(DELETES.test("deleteCredential(ctx, id)")).toBe(false);
  });

  /**
   * EVERY BULK WRITER OF `credential_item`, BY NAME (slice 99, the design
   * review's low). An erased login a client sent stays as a tombstone that
   * the database refuses to change (`credential_item_purge_guard`) — so a
   * bulk UPDATE whose WHERE can match one aborts the whole transaction it is
   * in: the member's removal would have, before `flagLoginsKnownBy` learned
   * `purgedAt: null`. Each writer here says why it cannot match a tombstone;
   * a new one fails this test until it says so too.
   */
  it("every bulk update of the logins table is listed with the reason it never touches an erased login", () => {
    const BULK = /\bcredentialItem\s*\.\s*(updateMany|updateManyAndReturn)\s*\(|\bUPDATE\s+"?credential_item\b/i;
    const reasons: Record<string, string> = {
      // `updateCredential`'s compare-and-set: `deletedAt: null` in the WHERE.
      "modules/vault/items.ts": "live rows only (deletedAt: null)",
      // The removal's flags: `purgedAt: null` in the WHERE.
      "modules/vault/offboarding.ts": "never an erased login (purgedAt: null)",
      // Unsealing: `deletedAt: null` and `sealedAt` set in the WHERE.
      "modules/vault/seal.ts": "live rows only (deletedAt: null)",
      // Show / hide: `deletedAt: null` in both WHEREs.
      "modules/vault/visibility.ts": "live rows only (deletedAt: null)",
      // Switching client logins off hides every SHOWN login: a tombstone is
      // INTERNAL by `credential_item_purged_shape`.
      "preferences/service.ts": "CLIENT_VISIBLE rows only; a tombstone is INTERNAL",
      // The purge itself: `purged_at IS NULL` in the WHERE.
      "modules/vault/retention.ts": "makes the tombstone (purged_at IS NULL)",
    };
    const writers = files.filter((f) => BULK.test(readFileSync(f, "utf8"))).map(rel);
    expect(writers.sort()).toEqual(Object.keys(reasons).sort());
  });

  /**
   * THE DOOR'S ALARM (slice 99, C67 (b)) runs as SYSTEM for the principal it
   * is handed and mails the owners and the contact. Only the three portal
   * brokers whose refusals it follows may call it — after their own
   * transaction, with a principal the contact's own proof just established.
   */
  it("only the client's door, the sealed ask and a contract's signature raise the door's alarm", () => {
    const callers = files.filter((f) => /\braiseDoorAlarm\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(
      [
        "modules/vault/door-alarm.ts",
        "modules/vault/index.ts",
        "modules/vault/portal-writes.ts",
        "modules/vault/sealed-portal-writes.ts",
        "modules/contracts/portal-writes.ts",
      ].sort(),
    );
  });

  /**
   * THE OFFBOARDING FLAGS (slice 94) and the cancelling of the departing
   * member's share links (C62 (a)) take the caller's transaction and gate
   * nothing themselves: the gate is the removal's `member:remove`, inside
   * that transaction, with the tenant row locked. Called from anywhere else
   * they would write flags and audit rows in a member's name for a removal
   * that never happened — so the name appears only where it is defined,
   * re-exported and called by the suspension.
   */
  it("only the member suspension flags the logins a member could know and cancels their links", () => {
    const allowed = ["modules/vault/offboarding.ts", "modules/vault/index.ts", "members/admin.ts"];
    const callers = files.filter((f) => /\b(flagLoginsKnownBy|revokeShareLinksMadeBy)\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /** And the links mailed TO a client's person (slice 144): cancelled only where that person's access ends. */
  it("only the end of a client person's access cancels the links they were sent", () => {
    const allowed = ["modules/vault/offboarding.ts", "modules/vault/index.ts", "clients/contact-access.ts"];
    const callers = files.filter((f) => /\brevokeShareLinksTo\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /** Whether a mail's words are still true (slice 146) is asked in the caller's transaction, ungated: by the one that asks before sending. */
  it("only the check before a mail goes asks the vault whether its mails are still true", () => {
    const allowed = ["modules/vault/mail-stands.ts", "modules/vault/index.ts", "notify/late-mail.ts"];
    const callers = files.filter((f) => /\b(stillAskedForALogin|sealedMailsStillTrue)\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE SHARE PAGE'S THREE ENTRY POINTS (slice 90) take a token and no
   * actor: the token IS the credential, and they run as SYSTEM in the
   * tenant the token names. Reached from anywhere but the share page they
   * would be a door with no wall around it — so, like the reminders' entry
   * point, their names may appear only where they are defined, re-exported
   * and called by that page.
   */
  it("only the share page calls the share links' token entry points", () => {
    const allowed = [
      "modules/vault/share-open.ts",
      "modules/vault/index.ts",
      "app/(portal)/portal/share/[token]/page.tsx",
      "app/(portal)/portal/share/[token]/actions.ts",
    ];
    const callers = files
      .filter((f) => /\b(previewShareLink|sendShareCode|openShareLink)\b/.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE CLIENT'S DOOR AND ITS LOOKS (slice 91) run as SYSTEM after the
   * contact's own proof, and take the portal SESSION's id — which only a
   * contact's own request has. Reached from the member plane they would be
   * View-as reading a client's logins (C52: never under View-as) — so their
   * names, and the projection's, may appear only where they are defined,
   * re-exported and called by the portal's logins page and its actions.
   */
  it("only the portal's logins page calls the client's door, its looks and its list", () => {
    const allowed = [
      "modules/vault/portal.ts",
      "modules/vault/portal-writes.ts",
      "modules/vault/index.ts",
      "app/(portal)/portal/logins/page.tsx",
      "app/(portal)/portal/logins/actions.ts",
    ];
    const callers = files
      .filter((f) =>
        /\b(startPortalLoginsDoor|resendPortalLoginsCode|openPortalLoginsDoor|readPortalLoginsDoor|lookAtPortalLogin|listPortalLogins)\b/.test(
          readFileSync(f, "utf8"),
        ),
      )
      .map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE SEALED ASK'S SYSTEM ENTRY POINT (slice 93) runs as SYSTEM for the
   * tenant it is handed, like the renewal reminders' — so only the daily
   * job may call it, with an id the job discovered.
   */
  it("only the sealed-ask job calls the sealed asks' system entry point", () => {
    const allowed = ["modules/vault/sealed-reminders.ts", "modules/vault/index.ts", "jobs/sealed-requests.ts"];
    const callers = files.filter((f) => /\bsendSealedAskMail\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE CLIENT'S ASK AND WHAT IT OPENS (slice 93) run as SYSTEM after the
   * contact's own proof, and take the portal SESSION's id — except the
   * nav's one bit (`portalHasSealedLogins`), which the portal frame asks
   * through `logins-shown.ts`. Reached from the member plane they would be
   * View-as asking for, or reading, a client's sealed logins — so their
   * names may appear only where they are defined, re-exported and called by
   * the portal's logins page, its actions and the frame's helper.
   */
  it("only the portal's logins page (and the frame's one bit) calls the sealed ask's broker", () => {
    const allowed = [
      "modules/vault/sealed-portal-writes.ts",
      "modules/vault/index.ts",
      "app/(portal)/portal/logins/page.tsx",
      "app/(portal)/portal/logins/actions.ts",
      "app/(portal)/portal/logins-shown.ts",
    ];
    const callers = files
      .filter((f) =>
        /\b(readSealedPortalState|portalHasSealedLogins|askToOpenSealedLogins|withdrawSealedAsk|confirmSealedAsk|listSealedPortalLogins|lookAtSealedLogin)\b/.test(
          readFileSync(f, "utf8"),
        ),
      )
      .map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE EXPORT'S BULK READ (slice 95) decrypts every listed login's secret
   * and seed in one call, with none of the export's gates — the door, two ✦
   * codes, a factor this minute, the member's reveal key, the scope and an
   * audit row per login all live in its one caller. So its name appears
   * only where it is defined and in that caller, and never in the index.
   */
  it("only the export calls the secret store's bulk read", () => {
    const allowed = ["modules/vault/secret-store.ts", "modules/vault/export.ts"];
    const callers = files.filter((f) => /\breadSecretsForExport\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * THE EXPORT'S ONE CALLER (slice 95's security review). "Always a fresh
   * code" (AUTHZ.md §7.5, CP4) holds because the export ACTION verifies the
   * member's authenticator code in the same request and hands the service
   * that stamp; the service itself only checks a factor is under a minute
   * old, which a vault-door step-up a moment earlier would also satisfy. So
   * another page or action calling it with the session's own actor would
   * export without a code — its name appears only where it is defined,
   * re-exported and called by that action.
   */
  it("only the export action calls the export", () => {
    const allowed = ["modules/vault/export.ts", "modules/vault/index.ts", "app/(tenant)/(authed)/vault/export-actions.ts"];
    const callers = files.filter((f) => /\bexportCredentials\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(callers.sort()).toEqual(allowed.sort());
  });

  /**
   * PORTAL SUBMISSION'S CALLERS (slice 96, C64). The broker takes a portal
   * principal and writes as SYSTEM after the contact's own proof; its write
   * is called only by the "Send us a login" action — which takes the
   * principal from the contact's session and nothing else — and its two
   * reads only by that page and the portal's home. The row shaper behind it
   * writes with no gate of its own (a client-attributed login, as SYSTEM),
   * so only the broker calls it, and it is never on the index.
   */
  it("only the send-login action writes through the submission broker, and only the broker shapes its row", () => {
    const writers = files.filter((f) => /\bsubmitPortalCredential\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(writers.sort()).toEqual(
      [
        "modules/vault/submission-portal-writes.ts",
        "modules/vault/index.ts",
        "app/(portal)/portal/send-login/actions.ts",
      ].sort(),
    );
    // The list of what a contact sent is read only by the send-login page,
    // which needs a real portal session — never by the home, which View-as
    // also renders under a MEMBER session (the design review's low): the
    // home asks the one bit.
    const listReaders = files.filter((f) => /\breadPortalSubmissions\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(listReaders.sort()).toEqual(
      [
        "modules/vault/submission-portal-writes.ts",
        "modules/vault/index.ts",
        "app/(portal)/portal/send-login/page.tsx",
      ].sort(),
    );
    const bitReaders = files.filter((f) => /\bportalCanSendLogins\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(bitReaders.sort()).toEqual(
      [
        "modules/vault/submission-portal-writes.ts",
        "modules/vault/index.ts",
        "app/(portal)/portal/portal-home.tsx",
        // The client's guide says how to send one only where the button is (slice 157).
        "app/(portal)/portal/guide/guide-view.tsx",
      ].sort(),
    );
    const shapers = files.filter((f) => /\binsertSubmittedCredential\b/.test(readFileSync(f, "utf8"))).map(rel);
    expect(shapers.sort()).toEqual(["modules/vault/submission.ts", "modules/vault/submission-portal-writes.ts"].sort());
  });

  it("the vault module never logs — but for the door's alarm's own failure, its name and code only", () => {
    const vault = files.filter((f) => rel(f).startsWith("modules/vault/"));
    expect(vault.length).toBeGreaterThan(5);
    const loggers = vault.filter((f) => /\bconsole\s*\./.test(readFileSync(f, "utf8"))).map(rel);
    // ONE exception (slice 99, the fix-pass review's low): an alarm check
    // that fails is swallowed so the client still gets their answer, and a
    // failure that repeats must not mean "no alarm, ever" in silence. The
    // file reads no secret; its one line carries the error's name and code.
    expect(loggers).toEqual(["modules/vault/door-alarm.ts"]);
    const text = readFileSync(join(SRC, "modules", "vault", "door-alarm.ts"), "utf8");
    expect(text.match(/\bconsole\s*\./g)).toEqual(["console."]);
    expect(text).toMatch(/console\.error\(`vault: the door's alarm check failed: \$\{e instanceof Error \? e\.name : typeof e\}\$\{code\}`\)/);
    // …and what `code` is, too: `String(e)` would be "Name: message" (the
    // fix-pass review's nit).
    expect(text).toContain(
      'const code = typeof e === "object" && e !== null && "code" in e ? ` (${String((e as { code: unknown }).code)})` : "";',
    );
    expect(text.match(/\bconst code\b/g)).toHaveLength(1);
    expect(text).not.toMatch(/\.message\b|\.stack\b|\.meta\b|\.cause\b|JSON\.stringify|String\(e\)|\$\{e\}/);
  });

  /**
   * THE VAULT'S PRECONDITION: NO SECOND FACTOR CAN BE HAD WITH THE PASSWORD.
   * Until slice 83 a MEMBER could read their authenticator's seed, swap
   * it, remove it or mint backup codes with a session and the password
   * (`src/auth/factor-policy.ts` froze only a SUPERADMIN's), which defeats
   * every step-up the vault relies on. This test used to PIN those four
   * open paths and keep every page and route away from the vault while
   * any stayed open; slice 83 closed them, so it now asserts none is open
   * — unconditionally, because a path re-opened later is the same hole
   * whether or not a screen has reached the vault yet.
   */
  it("no factor path opens on a session and the password — not even right after a step-up", () => {
    // EVERY guarded path (narrow review): reading the seed, swapping the
    // factor, removing it, or reissuing backup codes — a backup code also
    // passes the vault's step-up (`src/auth/step-up.ts`). A fresh stamp is
    // what a member's own step-up leaves behind every ten minutes, so it
    // must buy nothing without the reissue action's marker.
    const openWith = (mfaVerifiedAt: Date | null) =>
      [...GUARDED_FACTOR_PATHS].filter(
        (path) =>
          factorMutationVerdict({
            path,
            hasSession: true,
            hasVerifiedFactor: true,
            hasReissueIntent: false,
            mfaVerifiedAt,
            now: Date.now(),
          }) === "allow",
      );
    expect(openWith(null)).toEqual([]);
    expect(openWith(new Date())).toEqual([]);
    // Nor may a session ALONE check codes against an enrolled factor (the
    // security review's medium): only the step-up's marker opens that.
    expect(sessionVerifyVerdict({ enrolled: true, hasStepUpIntent: false })).not.toBe("allow");
  });

  it("the live guard tests no role and no plane — the exemption that left members open cannot grow back", () => {
    // The third narrow review's point: the policy is only half the
    // answer, because the GUARD builds its input, and it once passed
    // `hasVerifiedFactor: false` for every member. The policy has no field
    // a role could fill now; this keeps the guard from testing one — or the
    // PLANE, the shape of the very first draft (`plane !== "platform"`) —
    // on its own. A belt, not the proof: `src/auth/auth-audit.dbtest.ts`
    // drives the live endpoints as an enrolled member, and an early return
    // of any other shape is only that test's to catch.
    const source = readFileSync(join(SRC, "auth", "factor-guard.ts"), "utf8");
    // Comments name the old rule on purpose; only the code is held to it.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).toMatch(/factorMutationVerdict\(/);
    expect(code).toMatch(/sessionVerifyVerdict\(/);
    expect(code).not.toMatch(/\bplatformRole\b|\bisPlatformPrincipal\b|\bSUPERADMIN\b/);
    // No plane at all: the guard is not given one (the instance's own
    // `authCookies` name the cookie), so there is nothing to test it on.
    expect(code).not.toMatch(/\bplane\b|\bPlane\b|["'`](platform|member)["'`]/);
    // And it reads the session the way Better Auth does — a hand parser
    // disagreed with better-call's over a QUOTED cookie value, which
    // skipped the code-check refusal entirely (the fix-pass review's HIGH).
    expect(code).toMatch(/ctx\.getSignedCookie\(ctx\.context\.authCookies\.sessionToken\.name, ctx\.context\.secret\)/);
    expect(code).not.toMatch(/\.get\(["'`]cookie["'`]\)/);
  });
});

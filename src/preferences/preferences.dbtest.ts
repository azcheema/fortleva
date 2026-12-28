import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/* eslint-disable no-restricted-imports -- dbtest setup/cleanup uses the raw layer */
import { getPlatformClient } from "@/db/client";
import { RAIL_CODES } from "@/app/(tenant)/(authed)/nav";
import { withTenant, type TenantDb } from "@/db";
import { accessibleCodes, hasAccess, requireAccess } from "@/entitlements/resolver";
import { actorFor, noMfa, setupTenant } from "@/members/dbtest-fixture";
import { COMPANY_CHANGED_MAIL } from "@/notify/company-mail-key";
import { REPLY_TO_KEY, REPLY_TO_PENDING_KEY } from "@/notify/reply-address-resolve";
import { readAgencyFace } from "@/portal/agency";

import { LOCALES } from "@/i18n/config";

import { readCompanyFaceCard, updateCompanyFace } from "./company";
import { PORTAL_PREF_KEYS } from "./config";

import {
  getPreferences,
  setModuleEnabled,
  updatePreferences,
  type PreferenceCtx,
} from "./service";

/**
 * Preferences service against the real DB: settings:view / settings:edit
 * gates, Tenant.defaultLocale written on the tenant row, TenantPreference
 * keys, audit rows carry {key} only, and the module toggle really trips
 * gate 3 (DISABLED_BY_TENANT) for the module's permissions.
 */

let t: Awaited<ReturnType<typeof setupTenant>>;
let owner: PreferenceCtx;
let employee: PreferenceCtx;

beforeAll(async () => {
  t = await setupTenant("prefs");
  owner = { tenantId: t.tenantId, actor: t.seats.owner.actor };
  employee = { tenantId: t.tenantId, actor: t.seats.employee.actor };
});

afterAll(async () => {
  // A failed beforeAll leaves `t` unassigned, and Prisma DROPS an
  // undefined where-filter (the 2026-08-31 wipe) — nothing tenant-scoped
  // exists in that case anyway.
  if (t === undefined) return;
  const p = getPlatformClient();
  // The clients the rebuild test fed; client.tenant_id RESTRICTs the
  // tenant delete in cleanup(), which also sweeps search_index.
  await p.client.deleteMany({ where: { tenantId: t.tenantId } });
  await p.tenantPreference.deleteMany({ where: { tenantId: t.tenantId } });
  await p.emailOutbox.deleteMany({ where: { tenantId: t.tenantId } });
  await t.cleanup();
});

describe("preferences", () => {
  it("employee cannot read (settings:view) or write (settings:edit)", async () => {
    await expect(getPreferences(employee)).rejects.toMatchObject({ reason: "FORBIDDEN" });
    await expect(updatePreferences(employee, { weekStart: "SUNDAY" })).rejects.toMatchObject({
      reason: "FORBIDDEN",
    });
  });

  it("owner reads defaults, writes locale on the tenant row and the rest as keyed rows; audit has keys only", async () => {
    const before = await getPreferences(owner);
    expect(before.timezone).toBe("Europe/Stockholm");
    const changed = await updatePreferences(owner, {
      defaultLocale: "en",
      timezone: "America/Chicago",
      showIsoWeek: false,
      currencyDefault: "EUR",
    });
    expect(changed.sort()).toEqual(
      ["finance.currencyDefault", "locale.default", "ui.showIsoWeek", "ui.timezone"].sort(),
    );
    const tenant = await getPlatformClient().tenant.findUniqueOrThrow({ where: { id: t.tenantId } });
    expect(tenant.defaultLocale).toBe("en");
    const rows = await getPlatformClient().tenantPreference.findMany({ where: { tenantId: t.tenantId } });
    expect(new Map(rows.map((r) => [r.key, r.value]))).toEqual(
      new Map<string, unknown>([
        ["ui.timezone", "America/Chicago"],
        ["ui.showIsoWeek", false],
        ["finance.currencyDefault", "EUR"],
      ]),
    );
    const after = await getPreferences(owner);
    expect(after).toMatchObject({
      defaultLocale: "en",
      timezone: "America/Chicago",
      showIsoWeek: false,
      currencyDefault: "EUR",
      weekStart: "MONDAY",
    });
    const audits = await t.audits("preference.changed");
    expect(audits.length).toBe(4);
    for (const a of audits) {
      const meta = a.metadata as Record<string, unknown>;
      expect(Object.keys(meta)).toEqual(["key"]);
    }
    // Same value again ⇒ no write, no audit row.
    expect(await updatePreferences(owner, { timezone: "America/Chicago" })).toEqual([]);
    expect((await t.audits("preference.changed")).length).toBe(4);
  });

  it("the name and the privacy page clients read: a code a minute old at most, every owner told, and who did it on the card (slice 151)", async () => {
    const admin = t.seats.admin.memberId;
    const codeTyped = (secondsAgo: number): PreferenceCtx => ({
      tenantId: t.tenantId,
      actor: { memberId: admin, mfa: { enrolled: true, verifiedAt: new Date(Date.now() - secondsAgo * 1000) } },
    });
    const told = async () =>
      (
        await getPlatformClient().emailOutbox.findMany({
          where: { tenantId: t.tenantId, kind: COMPANY_CHANGED_MAIL },
          select: { receiverId: true },
        })
      ).map((m) => m.receiverId);
    const changes = async () => (await t.audits("tenant.company_changed")).map((a) => (a.metadata as { changes: unknown }).changes);
    const card = () => readCompanyFaceCard(owner);
    // The service takes a code for a minute, and this test may be longer about it.
    const ownerNow = (): PreferenceCtx => ({ tenantId: t.tenantId, actor: actorFor(t.seats.owner.memberId) });

    const { name } = await card();
    expect(await card()).toEqual({ name, privacyUrl: null, changed: null, canEdit: true });
    await expect(readCompanyFaceCard(employee)).rejects.toMatchObject({ reason: "FORBIDDEN" });
    await expect(updateCompanyFace(employee, { name: "Mine" })).rejects.toMatchObject({ reason: "FORBIDDEN" });
    // No authenticator, or a code from before this form was opened: a sign-in left open changes nothing.
    for (const ctx of [{ tenantId: t.tenantId, actor: noMfa(admin) }, codeTyped(90)]) {
      await expect(updateCompanyFace(ctx, { name: "Mine" })).rejects.toMatchObject({ reason: "MFA_REQUIRED" });
    }
    for (const no of ["", " ", null, "hej@byran.se", "www.byran.se", "x".repeat(61)]) {
      await expect(updateCompanyFace(ownerNow(), { name: no }), String(no)).rejects.toMatchObject({ code: "WORKSPACE_NAME_INVALID" });
    }
    await expect(updateCompanyFace(ownerNow(), { name: "Byrån", privacyUrl: "http://byran.se" })).rejects.toMatchObject({ code: "PRIVACY_URL_INVALID" });
    expect([await card(), await changes(), await told()]).toEqual([{ name, privacyUrl: null, changed: null, canEdit: true }, [], []]);

    expect(await updateCompanyFace(codeTyped(5), { name: "  Göteborgs   Byrå ", privacyUrl: "byran.se/integritet" })).toEqual(["name", "privacyUrl"]);
    expect(await card()).toMatchObject({ name: "Göteborgs Byrå", privacyUrl: "https://byran.se/integritet", changed: { by: expect.stringMatching(/^admin-prefs-/) } });
    // The same again is nothing changed: no second line in the trail, and nobody told.
    expect(await updateCompanyFace(ownerNow(), { name: "Göteborgs Byrå", privacyUrl: "https://byran.se/integritet" })).toEqual([]);
    expect(await changes()).toEqual([{ name: { from: name, to: "Göteborgs Byrå" }, privacyUrl: { from: null, to: "https://byran.se/integritet" } }]);
    expect(await told()).toEqual([t.seats.owner.memberId]);

    // Emptied, there is no link again, and no row left to read one from.
    expect(await updateCompanyFace(ownerNow(), { name, privacyUrl: null })).toEqual(["name", "privacyUrl"]);
    expect(await card()).toMatchObject({ name, privacyUrl: null, changed: { by: expect.stringMatching(/^owner-prefs-/) } });
    expect(await getPlatformClient().tenantPreference.count({ where: { tenantId: t.tenantId, key: PORTAL_PREF_KEYS.privacyUrl } })).toBe(0);
    expect(await told()).toHaveLength(2);
  });

  it("what a client is shown of the workspace: only an address its mailbox has confirmed, only a page that is https (slice 151)", async () => {
    const p = getPlatformClient();
    const store = (key: string, value: unknown) =>
      p.tenantPreference.upsert({
        where: { tenantId_key: { tenantId: t.tenantId, key } },
        create: { tenantId: t.tenantId, key, value: value as object },
        update: { value: value as object },
      });
    const { name } = await readCompanyFaceCard(owner);
    const shown = () => readAgencyFace(t.tenantId);
    expect(await shown()).toEqual({ name, contactEmail: null, privacyUrl: null });
    // One that was asked for, and that its mailbox has not answered from.
    await store(REPLY_TO_PENDING_KEY, { email: "hej@test.invalid", confirmedAt: new Date().toISOString(), requestedByMemberId: null });
    await store(PORTAL_PREF_KEYS.privacyUrl, "http://byran.se/integritet");
    expect(await shown()).toEqual({ name, contactEmail: null, privacyUrl: null });
    await store(REPLY_TO_KEY, { email: "hej@test.invalid", confirmedAt: new Date().toISOString(), requestedByMemberId: null });
    await store(PORTAL_PREF_KEYS.privacyUrl, "https://byran.se/integritet");
    expect(await shown()).toEqual({ name, contactEmail: "hej@test.invalid", privacyUrl: "https://byran.se/integritet" });
    await p.tenantPreference.deleteMany({ where: { tenantId: t.tenantId, key: { in: [REPLY_TO_KEY, REPLY_TO_PENDING_KEY, PORTAL_PREF_KEYS.privacyUrl] } } });
  });

  it("module toggle: ✦ settings:manage_modules; off ⇒ gate 3 denies the module's permissions", async () => {
    await expect(setModuleEnabled(employee, "portal", false)).rejects.toMatchObject({
      reason: "FORBIDDEN",
    });
    await expect(
      setModuleEnabled({ tenantId: t.tenantId, actor: { memberId: t.seats.owner.memberId } }, "portal", false),
    ).rejects.toMatchObject({ reason: "MFA_REQUIRED" });

    await setModuleEnabled(owner, "portal", false);
    expect((await getPreferences(owner)).modules.portal).toBe(false);
    await withTenant(t.tenantId, { type: "member", id: t.seats.owner.memberId }, async (tx) => {
      await expect(
        requireAccess(tx, t.tenantId, t.seats.owner.actor, "client:manage_contacts"),
      ).rejects.toMatchObject({ reason: "DISABLED_BY_TENANT" });
    });
    await setModuleEnabled(owner, "portal", true);
    await withTenant(t.tenantId, { type: "member", id: t.seats.owner.memberId }, async (tx) => {
      await requireAccess(tx, t.tenantId, t.seats.owner.actor, "client:manage_contacts");
    });
  });

  it("THE RAIL HIDES A MODULE THE TENANT SWITCHED OFF OR THE PLAN LEAVES OUT — code for code with hasAccess", async () => {
    // UI.md §3.1. The shell asks `accessibleCodes` over `RAIL_CODES` on
    // every render; before 2026-09-25 it asked the permission gate only,
    // so Time stayed in the rail for a tenant that had switched time
    // tracking off, over a page that then refused. Asked here exactly as
    // the layout asks it, and held to `hasAccess` on the same tree.
    // A transaction per question, so no one transaction carries the reads
    // of every rail code's `hasAccess` over a slow link (the list grows with
    // the rail — slice 73 added `work_item:change_visibility` for quick
    // create's "Client can see", slice 128 `work_item:view` for Calendar).
    const asOwner = <T>(fn: (tx: TenantDb) => Promise<T>) =>
      withTenant(t.tenantId, { type: "member", id: t.seats.owner.memberId }, fn);
    const rail = async () => {
      const held = await asOwner((tx) => accessibleCodes(tx, t.tenantId, t.seats.owner.actor, RAIL_CODES));
      const each = new Set<string>();
      for (const code of RAIL_CODES) {
        if (await asOwner((tx) => hasAccess(tx, t.tenantId, t.seats.owner.actor, code))) each.add(code);
      }
      return { held, each };
    };

    const open = await rail();
    expect(open.held).toEqual(open.each);
    expect(open.held.has("time:track") && open.held.has("document:view")).toBe(true);

    // Gate 3, through the owner's own switch.
    await setModuleEnabled(owner, "time", false);
    try {
      const off = await rail();
      expect(off.held).toEqual(off.each);
      expect(off.held.has("time:track")).toBe(false);
      expect(off.held.has("rate:view_bill")).toBe(false);
      expect(off.held.has("document:view")).toBe(true);
    } finally {
      await setModuleEnabled(owner, "time", true);
    }

    // Gate 2, on this suite's own tenant row: the plan leaves Files out.
    const p = getPlatformClient();
    await p.tenant.update({
      where: { id: t.tenantId },
      data: { entitlements: { modules: { documentation: false } } },
    });
    try {
      const unplanned = await rail();
      expect(unplanned.held).toEqual(unplanned.each);
      expect(unplanned.held.has("document:view")).toBe(false);
      expect(unplanned.held.has("time:track")).toBe(true);
    } finally {
      // `provisionTenant` writes `{}`; the documents suite restores the same.
      await p.tenant.update({ where: { id: t.tenantId }, data: { entitlements: {} } });
    }
    // About thirty short transactions in a row: over the dev link that is
    // most of vitest's 30 s default, so this case says how long it may take
    // (`time/export.dbtest.ts` does the same). CI's local Postgres needs none of it.
  }, 120_000);
});

describe("the search index follows the workspace language (search/rebuild.ts)", () => {
  /**
   * Every search_index row is stemmed in the language it was FED in
   * (`lang` per row, `search` STORED and generated from it). A locale
   * change must restamp them in the same transaction — else a Swedish
   * workspace that switches to English keeps searching yesterday's rows
   * with today's stemmer — and must say so once, in the audit log, with
   * a row count and nothing else.
   *
   * The probe word is "running": english_stem reduces it to 'run',
   * swedish_stem leaves it whole, so an English query for 'run' finds
   * the row ONLY if the stored tsvector was regenerated under the new
   * config. Comparing `lang` alone would pass with a stale vector.
   *
   * The fixture tenant holds no index rows at provisioning (nothing the
   * six feed triggers watch is created), so the file's earlier locale
   * flip wrote NO search.index_rebuilt row — the zero-row rule the last
   * test pins. Every count below is a delta all the same.
   */
  const suffix = randomUUID().slice(0, 8).replace(/-/g, "");
  const BULK = 200;
  const p = () => getPlatformClient();

  const rows = async () => {
    const r = await p().$queryRaw<{ n: number; sv: boolean | null; en: boolean | null; agrees: boolean | null }[]>`
      SELECT count(*)::int AS n,
             bool_and(lang = 'public.fortleva_sv'::regconfig) AS sv,
             bool_and(lang = 'public.fortleva_en'::regconfig) AS en,
             -- the TypeScript CASE and the trigger's search_lang() must
             -- never disagree; this is where drift would show
             bool_and(lang = search_lang(tenant_id)) AS agrees
        FROM search_index
       WHERE tenant_id = ${t.tenantId}`;
    return r[0]!;
  };
  /** Does an ENGLISH-stemmed query find the "Running repairs" client? */
  const englishFinds = async (): Promise<boolean> => {
    const r = await p().$queryRaw<{ hit: boolean | null }[]>`
      SELECT bool_or(search @@ to_tsquery('public.fortleva_en', 'run')) AS hit
        FROM search_index
       WHERE tenant_id = ${t.tenantId} AND entity_type = 'CLIENT'`;
    return r[0]?.hit === true;
  };
  const rebuilds = () => t.audits("search.index_rebuilt");

  it("restamps every row's lang in the locale-change transaction and regenerates the tsvector", async () => {
    // A KNOWN starting language, set raw so it writes no event of its own.
    await p().tenant.update({ where: { id: t.tenantId }, data: { defaultLocale: "sv" } });
    await p().client.create({ data: { tenantId: t.tenantId, name: `Running repairs ${suffix}` } });
    await p().client.createMany({
      data: Array.from({ length: BULK }, (_, i) => ({ tenantId: t.tenantId, name: `Bulk client ${i} ${suffix}` })),
    });
    let r = await rows();
    expect(r.n).toBe(BULK + 1);
    expect(r.sv).toBe(true); // fed from the tenant's locale by search_lang()
    expect(r.agrees).toBe(true);
    expect(await englishFinds()).toBe(false); // 'running' under swedish_stem is not 'run'
    const before = (await rebuilds()).length;

    const started = performance.now();
    const changed = await updatePreferences(owner, { defaultLocale: "en" });
    const elapsedMs = Math.round(performance.now() - started);
    expect(changed).toEqual(["locale.default"]);

    r = await rows();
    expect(r.n).toBe(BULK + 1);
    expect(r.en).toBe(true);
    expect(r.agrees).toBe(true);
    // The STORED column was regenerated, not merely relabelled.
    expect(await englishFinds()).toBe(true);

    const after = await rebuilds();
    expect(after.length).toBe(before + 1);
    const event = after.at(-1)!;
    expect(event.targetType).toBe("Tenant");
    expect(event.targetId).toBe(t.tenantId);
    expect(event.actorId).toBe(t.seats.owner.memberId);
    // Enum keys and a count — no text.
    expect(event.metadata).toEqual({ reason: "locale_changed", from: "sv", to: "en", rows: BULK + 1 });
    // Read as a measurement, not a pass: the restamp runs inside the
    // settings save's default 5 s budget (search/rebuild.ts).
    console.info(`[search/rebuild] ${BULK + 1} rows restamped; updatePreferences took ${elapsedMs} ms`);
  });

  it("goes both ways, writes nothing for a no-op, and writes NO event when no row was restamped", async () => {
    const before = (await rebuilds()).length;
    expect(await updatePreferences(owner, { defaultLocale: "sv" })).toEqual(["locale.default"]);
    const r = await rows();
    expect(r.sv).toBe(true);
    expect(r.agrees).toBe(true);
    const back = await rebuilds();
    expect(back.length).toBe(before + 1);
    expect(back.at(-1)!.metadata).toEqual({ reason: "locale_changed", from: "en", to: "sv", rows: BULK + 1 });

    // Same value again: nothing written, nothing audited (this file's rule).
    expect(await updatePreferences(owner, { defaultLocale: "sv" })).toEqual([]);
    expect((await rebuilds()).length).toBe(before + 1);

    // An empty index has nothing to rebuild. The locale change is still
    // preference.changed; no search.index_rebuilt claims a rebuild that
    // touched no row.
    await p().$executeRaw`DELETE FROM search_index WHERE tenant_id = ${t.tenantId}`;
    const prefsBefore = (await t.audits("preference.changed")).length;
    expect(await updatePreferences(owner, { defaultLocale: "en" })).toEqual(["locale.default"]);
    expect((await t.audits("preference.changed")).length).toBe(prefsBefore + 1);
    expect((await rebuilds()).length).toBe(before + 1);
  });
});

describe("the app's locale→config table and the database's own must agree", () => {
  /**
   * `restampSearchLang` maps a locale to a text-search configuration in
   * TypeScript; the six feed triggers map it again in SQL, through
   * `search_lang()`. Both are needed and only one of them is
   * type-checked: adding a locale breaks the build at `CONFIG_OF`, but
   * `search_lang()` is a CASE in a migration, and it FAILS OPEN to
   * English. A locale added without that migration would leave the
   * restamp writing the new config while every row fed afterwards got
   * `fortleva_en` — one tenant's index split across two configs, which
   * is the exact stranding the restamp exists to prevent.
   *
   * So this walks every locale the app offers and asks the database
   * what it would stamp. It passes today; it fails the day someone adds
   * a language and forgets the migration, which is the only moment it
   * could ever be useful.
   */
  it("search_lang() answers for every member of LOCALES, not just the two that happen to agree", async () => {
    const p = getPlatformClient();
    const original = (await p.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).defaultLocale;
    try {
      for (const locale of LOCALES) {
        await p.tenant.update({ where: { id: t.tenantId }, data: { defaultLocale: locale } });
        // Compared AS regconfig, never as text: `regconfig`'s text form
        // is schema-qualified only when the config is not visible on the
        // caller's search_path, so a text comparison asserts the
        // connection's search_path as much as the mapping.
        const [row] = await p.$queryRaw<{ ok: boolean }[]>`
          SELECT search_lang(${t.tenantId}) = ${`public.fortleva_${locale}`}::regconfig AS ok`;
        expect(row?.ok, `search_lang() must answer fortleva_${locale} for locale "${locale}"`).toBe(true);
      }
    } finally {
      await p.tenant.update({ where: { id: t.tenantId }, data: { defaultLocale: original } });
    }
  });
});

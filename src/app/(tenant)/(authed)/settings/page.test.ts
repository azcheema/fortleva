import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { permissionsForTemplate, type TemplateKey } from "@/authz/catalog";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * WHAT THE SETTINGS PAGE SAYS HOURLY RATES IS FOR (slice 159; C121 (b)): what an
 * hour costs the client, and to an owner what it costs the agency as well. An
 * administrator and a manager open the page and find nothing of the second on
 * it, so it is not promised to them.
 */
const seen = vi.hoisted(() => ({ codes: new Set<string>(), locale: "en" as "en" | "sv" }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "nav") => createTranslator({ locale: seen.locale, namespace, messages: seen.locale === "en" ? en : sv }),
}));
vi.mock("@/auth/session", () => ({ requireMemberSession: async () => ({}) }));
vi.mock("@/members/tenant-context", () => ({ getActiveMembership: async () => ({ tenantId: "t1", memberId: "m1" }), mfaStateOf: () => ({}) }));
vi.mock("@/db", () => ({ withTenant: (_tenantId: string, _principal: unknown, read: (tx: unknown) => unknown) => read({}) }));
vi.mock("@/authz/authorize", () => ({ effectivePermissions: async () => seen.codes }));
vi.mock("@/entitlements/resolver", () => ({
  accessibleCodes: async (_tx: unknown, _tenantId: string, _member: unknown, asked: readonly string[]) => new Set(asked.filter((code) => seen.codes.has(code))),
}));

const { default: SettingsPage } = await import("./page");

/** The line under "Hourly rates", or null where the member does not have it. */
async function line(role: TemplateKey, locale: "en" | "sv"): Promise<string | null> {
  seen.codes = new Set(permissionsForTemplate(role).map((permission) => permission.code));
  seen.locale = locale;
  const entry = renderToStaticMarkup(await SettingsPage()).match(/data-setting="rates".*?<\/a>/s)?.[0];
  return entry?.match(/text-muted-foreground">([^<]+)</)?.[1] ?? null;
}

describe("Hourly rates on the Settings page", () => {
  it.each([
    ["en", en],
    ["sv", sv],
  ] as const)("speaks of the agency's own costs to an owner alone, in %s", async (locale, messages) => {
    const { what, ratesWithoutCost } = messages.settings.index;
    expect(await line("owner", locale)).toBe(what.rates);
    expect(await line("admin", locale)).toBe(ratesWithoutCost);
    expect(await line("manager", locale)).toBe(ratesWithoutCost);
    expect(await line("employee", locale)).toBeNull();
    expect(what.rates).not.toBe(ratesWithoutCost);
  });
});

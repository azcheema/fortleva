import { beforeEach, describe, expect, it, vi } from "vitest";

import { fail } from "@/lib/domain-error";
import en from "@/messages/en.json";

/**
 * WHAT A SIGNATURE'S ACTION SAYS ABOUT THE PASSWORD (slice 159; C121 (c)). The
 * card takes the refused password out of its field and keeps everything else
 * when, and only when, the answer is about the password. How a try is counted and
 * what the database keeps is `contract-portal.dbtest.ts`'s.
 */

const { decide, check, revalidate } = vi.hoisted(() => ({
  decide: vi.fn<(principal: unknown, contractId: string, input: unknown, checkPassword: () => Promise<unknown>) => Promise<unknown>>(),
  check: vi.fn<(headers: unknown, password: string) => Promise<unknown>>(),
  revalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const { nameTheAgency } = await import("@/i18n/agency");
  const messages = nameTheAgency(en, "Naxdor", "en");
  return { getTranslations: async (namespace: "portal") => createTranslator({ locale: "en", namespace, messages }) };
});
vi.mock("@/portal/context", () => ({ requirePortalContext: async () => ({ principal: { contactId: "c1" } }) }));
vi.mock("@/auth/portal-password", () => ({ checkContactPassword: check }));
vi.mock("@/modules/contracts/portal-sign", () => ({ decidePortalContract: decide }));
vi.mock("@/modules/contracts/portal-writes", () => ({ resolvePortalContractPdf: vi.fn() }));

const { decideContractAction } = await import("./actions");

const SIGN = { decision: "SIGNED", accepted: true, typedName: " Eva  Ek ", password: "her own" };
const decidedAt = new Date("2026-12-30T10:00:00.000Z");
const refused = (code: Parameters<typeof fail>[0]) => async () => fail(code);

beforeEach(() => vi.clearAllMocks());

describe("signing with a password", () => {
  it("hands over the name as it is kept, and the password to nobody but the check", async () => {
    decide.mockResolvedValueOnce({ status: "SIGNED", decidedAt, changed: true });
    expect(await decideContractAction("k1", SIGN)).toEqual({ ok: true, status: "SIGNED", decidedAt: decidedAt.toISOString(), changed: true });
    const [principal, contractId, input, ask] = decide.mock.calls[0]!;
    expect([principal, contractId, input]).toEqual([{ contactId: "c1" }, "k1", { decision: "SIGNED", typedName: "Eva Ek" }]);
    // Nothing is checked until the service asks for it.
    expect(check).not.toHaveBeenCalled();
    await ask();
    expect(check).toHaveBeenCalledExactlyOnceWith(expect.any(Headers), "her own");
    expect(revalidate).toHaveBeenCalledOnce();
  });

  it("asks for it when none was typed, and that is no try", async () => {
    for (const password of [undefined, "", 7]) {
      expect(await decideContractAction("k1", { ...SIGN, password })).toEqual({ ok: false, message: en.portal.contracts.sign.passwordMissing, password: true });
    }
    expect(decide).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it("looks at the tick and the name first, and says nothing of a password", async () => {
    for (const missing of [{ accepted: false }, { accepted: "true" }, { typedName: " " }, { typedName: "x".repeat(201) }]) {
      expect(await decideContractAction("k1", { ...SIGN, ...missing })).toEqual({ ok: false, message: en.domainErrors.INVALID_INPUT });
    }
    expect(decide).not.toHaveBeenCalled();
  });

  it("says that it is about the password when it is, and only then", async () => {
    for (const code of ["PASSWORD_WRONG", "PASSWORD_LIMITED"] as const) {
      decide.mockImplementationOnce(refused(code));
      expect(await decideContractAction("k1", SIGN)).toEqual({ ok: false, message: en.domainErrors[code], password: true });
    }
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    decide.mockImplementationOnce(refused("REQUEST_BUSY"));
    expect(await decideContractAction("k1", SIGN)).toEqual({ ok: false, message: expect.stringContaining("Try again, or get in touch with Naxdor.") });
    expect(revalidate).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("asks nobody who declines for one", async () => {
    decide.mockResolvedValueOnce({ status: "DECLINED", decidedAt, changed: true });
    expect(await decideContractAction("k1", { decision: "DECLINED", reason: " Too dear " })).toMatchObject({ ok: true, status: "DECLINED" });
    expect(decide.mock.calls[0]![2]).toEqual({ decision: "DECLINED", reason: "Too dear" });
  });
});

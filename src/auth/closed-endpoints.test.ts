import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CLOSED_ENDPOINTS,
  isClosedEndpoint,
  isSignUpLink,
  refuseClosedEndpoint,
  refuseServerOnlyOverHttp,
  SERVER_ONLY_ENDPOINTS,
} from "./closed-endpoints";

/**
 * The list is the control, so both of its halves are pinned: what it
 * closes, and — the half a careless edit breaks the product with — what it
 * must leave open. The dbtests (`plane-endpoints.dbtest.ts`) prove the list
 * is WIRED into both instances; this proves it says what it should.
 */

describe("what the member plane does not serve", () => {
  it.each([
    // The library's GET callback: the mailed link is our screen (C30), so
    // nothing uses it.
    "/reset-password/:token",
    "/send-verification-email",
    "/change-email",
    // C30: it confirmed on the link alone, on a bare GET; the confirmation
    // page's action demands the link AND the password instead.
    "/verify-email",
  ])("%s", (path) => {
    expect(isClosedEndpoint("member", path)).toBe(true);
  });

  it.each([
    "/sign-in/email",
    "/sign-up/email",
    // Re-opened deliberately with member account recovery (C30).
    "/request-password-reset",
    "/reset-password",
    "/sign-out",
    "/get-session",
    "/change-password",
    "/two-factor/enable",
    "/two-factor/verify-totp",
    "/two-factor/verify-backup-code",
    "/two-factor/generate-backup-codes",
  ])("still serves %s", (path) => {
    expect(isClosedEndpoint("member", path)).toBe(false);
  });
});

describe("what answers our own server and no request", () => {
  const request = new Request("https://app.example.test/api/auth/anything", { method: "POST" });

  it("is the portal's two password checks (slice 91) and a member's own name and language (slice 147)", () => {
    expect([...SERVER_ONLY_ENDPOINTS.portal].sort()).toEqual(["/change-password", "/verify-password"]);
    expect([...SERVER_ONLY_ENDPOINTS.member]).toEqual(["/update-user"]);
  });

  it.each([
    ["portal", "/verify-password"],
    ["portal", "/change-password"],
    ["member", "/update-user"],
  ] as const)("%s: %s is refused over HTTP and served to a server-side call", (plane, path) => {
    expect(() => refuseServerOnlyOverHttp({ path, request }, plane)).toThrow(expect.objectContaining({ statusCode: 404 }));
    expect(() => refuseServerOnlyOverHttp({ path }, plane)).not.toThrow();
  });

  it.each(["/sign-in/email", "/sign-out", "/get-session", "/reset-password"])("leaves %s alone", (path) => {
    for (const plane of ["member", "portal"] as const) expect(() => refuseServerOnlyOverHttp({ path, request }, plane)).not.toThrow();
  });

  it("the member plane's /change-password is the form on /account, and stays open", () => {
    expect(() => refuseServerOnlyOverHttp({ path: "/change-password", request }, "member")).not.toThrow();
  });
});

describe("what the platform plane does not serve", () => {
  it.each([
    "/request-password-reset",
    "/reset-password",
    "/reset-password/:token",
    "/send-verification-email",
    "/verify-email",
    "/update-user",
  ])("%s", (path) => {
    expect(isClosedEndpoint("platform", path)).toBe(true);
  });

  it.each([
    "/sign-in/email",
    "/sign-out",
    "/get-session",
    "/two-factor/enable",
    "/two-factor/verify-totp",
    "/two-factor/verify-backup-code",
  ])("still serves %s", (path) => {
    expect(isClosedEndpoint("platform", path)).toBe(false);
  });
});

describe("what the portal does not serve", () => {
  it("/verify-email: accepting an invitation is what confirms a contact's address", () => {
    expect(isClosedEndpoint("portal", "/verify-email")).toBe(true);
  });

  it("/update-user: a contact's name is the agency's own note of who they are", () => {
    expect(isClosedEndpoint("portal", "/update-user")).toBe(true);
  });

  it.each(["/sign-in/email", "/request-password-reset", "/reset-password", "/sign-out", "/get-session"])(
    "still serves %s",
    (path) => {
      expect(isClosedEndpoint("portal", path)).toBe(false);
    },
  );
});

describe("the refusal", () => {
  it("is a 404 for a closed endpoint, and nothing at all for an open one", () => {
    expect(() => refuseClosedEndpoint({ path: "/request-password-reset" }, "platform")).toThrow(
      expect.objectContaining({ statusCode: 404 }),
    );
    expect(() => refuseClosedEndpoint({ path: "/sign-in/email" }, "platform")).not.toThrow();
  });

  it("closes the reset on the PLATFORM plane still — C30 re-opened the member plane's only", () => {
    for (const path of ["/request-password-reset", "/reset-password", "/reset-password/:token"]) {
      expect(isClosedEndpoint("platform", path)).toBe(true);
    }
  });

  it("is keyed on the ENDPOINT's declared path — the token-bearing route by its pattern", () => {
    // `ctx.path` is `endpoint.path` (better-auth's dispatch), so a concrete
    // token never reaches this function; the pattern does.
    expect(CLOSED_ENDPOINTS.member.has("/reset-password/:token")).toBe(true);
    expect(CLOSED_ENDPOINTS.platform.has("/reset-password/:token")).toBe(true);
    expect(isClosedEndpoint("member", "/reset-password/abc123")).toBe(false);
  });
});

/** A JWT-shaped string whose payload is these exact bytes; the signature is irrelevant to a decode. */
const jwtOf = (payload: Buffer | string): string =>
  [
    Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
    Buffer.from(payload).toString("base64url"),
    "signature",
  ].join(".");
const jwt = (claims: unknown): string => jwtOf(JSON.stringify(claims));

describe("only a plain sign-up link reads as one (the confirmation page's holder relies on it)", () => {
  const now = Math.floor(Date.now() / 1000);

  it("accepts sign-up's link — {email, iat, exp}, and the account's id since Better Auth 1.7", () => {
    const claims = { email: "a@test.invalid", iat: now, exp: now + 3600 };
    expect(isSignUpLink(jwt(claims))).toBe(true);
    expect(isSignUpLink(jwt({ ...claims, userId: "0199a0de-0000-7000-8000-000000000000" }))).toBe(true);
  });

  it.each([
    ["a change-email-verification link", { email: "a@test.invalid", updateTo: "b@test.invalid", requestType: "change-email-verification" }],
    ["a change-email-confirmation link", { email: "a@test.invalid", updateTo: "b@test.invalid", requestType: "change-email-confirmation" }],
    ["the legacy change-email shape (updateTo alone)", { email: "a@test.invalid", updateTo: "b@test.invalid" }],
    ["a requestType alone", { email: "a@test.invalid", requestType: "anything" }],
    ["an updateTo that is not even a string", { email: "a@test.invalid", updateTo: 1 }],
    ["claims that are an array", ["updateTo"]],
    ["claims that are null", null],
  ])("refuses %s", (_label, claims) => {
    expect(isSignUpLink(jwt(claims))).toBe(false);
  });

  it("FAILS CLOSED: refuses what it cannot read — a byte-order mark first of all, which jose would read", () => {
    // The fix review's bypass: Node's decode keeps U+FEFF and JSON.parse throws
    // on it, while jose's TextDecoder strips it and reads the claims. The first
    // version let every unreadable token through to the library.
    const bom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify({ email: "a@test.invalid", updateTo: "b@test.invalid" })),
    ]);
    for (const token of [jwtOf(bom), "not-a-jwt", "a.%%%.c", "a.bm90IGpzb24.c", "a..c", "a.b", "a.b.c.d", ""]) {
      expect(isSignUpLink(token)).toBe(false);
    }
  });
});


describe("every instance consults it, first", () => {
  /**
   * A source check, like `audit-hook-guard.test.ts`, because importing the
   * instances reaches the database. The dbtests drive the real handlers;
   * this is the cheap tripwire that fails in the unit job, before anything
   * is migrated, if an instance stops calling the refusal or calls it
   * after work that a closed endpoint should never cost.
   */
  const hookOf = (file: string): string => {
    const source = readFileSync(join(process.cwd(), "src", "auth", file), "utf8");
    // The first of its statements, without the comments between them.
    const at = source.indexOf("before: createAuthMiddleware(async (ctx) => {");
    expect(at, file).toBeGreaterThan(-1);
    return source.slice(at, at + 900).replace(/^\s*\/\/.*$/gm, "").replace(/\s+/g, " ");
  };

  it.each([
    ["member", "index.ts"],
    ["portal", "portal.ts"],
  ])("the %s instance refuses before its limiter, what is closed first and then what is the server's alone", (plane, file) => {
    expect(hookOf(file)).toMatch(
      new RegExp(
        String.raw`\(ctx\) => \{ refuseClosedEndpoint\(ctx, "${plane}"\); refuseServerOnlyOverHttp\(ctx, "${plane}"\); await enforceAuthRateLimit\(ctx, "${plane}"\);`,
      ),
    );
  });

  it("the platform instance refuses before its limiter", () => {
    expect(hookOf("platform.ts")).toMatch(/\(ctx\) => \{ refuseClosedEndpoint\(ctx, "platform"\); await enforceAuthRateLimit\(ctx, "platform"\);/);
  });

  it("the member instance checks sign-up input before the library branches, refuses a console principal's reset, and answers every sign-up alike", () => {
    const source = readFileSync(join(process.cwd(), "src", "auth", "index.ts"), "utf8");
    expect(source).toMatch(
      /await enforceAuthRateLimit\(ctx, "member"\);\s*refuseUnsafeSignUp\(ctx\);\s*await refuseResetOfConsolePrincipal\(ctx\);/,
    );
    expect(source).toMatch(/after:\s*createAuthMiddleware\(async \(ctx\) => answerSignUpAlike\(ctx\)\)/);
  });

  it("the platform instance configures no reset mail, and neither configures change-email", () => {
    // C30 gave the MEMBER instance a reset mail again, with its controls; the
    // console's password stays the operator script's.
    const platform = readFileSync(join(process.cwd(), "src", "auth", "platform.ts"), "utf8");
    expect(platform).not.toMatch(/\bsendResetPassword\s*:/);
    for (const file of ["index.ts", "platform.ts"]) {
      const source = readFileSync(join(process.cwd(), "src", "auth", file), "utf8");
      expect(source).not.toMatch(/\bchangeEmail\s*:/);
    }
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError } from "better-auth/api";
import { symmetricDecrypt } from "better-auth/crypto";

/* eslint-disable no-restricted-imports -- dbtest reads/cleans via the raw layer */
import { getPlatformClient, runtimeClient } from "@/db/client";
import { withRequestContext } from "@/lib/request-context";
import { provisionTenant } from "@/members/provisioning";
import { allowStrict, RATE_LIMIT_POLICIES, resetLocalLimiter } from "@/ratelimit";

import { onLoginSucceeded, onMfaChanged, recordForUserMemberships } from "./audit-hooks";
import { auth } from "./index";
import { platformAuth } from "./platform";
import { runWithReissueIntent } from "./reissue-intent";
import { verifyStepUpWithHeaders } from "./step-up";

/**
 * Auth audit hooks + step-up against the real Better Auth instance and
 * the real app_runtime role: (1) the hook bodies fan out one TENANT row
 * per ACTIVE membership carrying the request context; (2) the wired
 * hooks fire on the actual sign-in / 2FA / password paths;
 * (3) Session.mfaVerifiedAt is stamped by a fresh factor and by
 * verifyStepUp, and left NULL by a password-only sign-in.
 */

const run = randomUUID().slice(0, 8);
const email = `mfa-${run}@test.invalid`;
// Per run, never a literal: this repository is public, and a run killed before
// afterAll would leave a verified account behind with its password printed here.
const password = `pw-${randomUUID()}`;
// The change-password case's new password, by the same rule (it was a literal).
const changedPassword = `pw2-${randomUUID()}`;
let userId: string;
let tenantId: string;
let memberId: string;

const platform = getPlatformClient();

/** Turn a Better Auth response's Set-Cookie headers into a request Cookie header. */
const cookieJar = (headers: Headers | undefined, prior = ""): string => {
  const jar = new Map<string, string>();
  for (const pair of prior.split(";").map((s) => s.trim()).filter(Boolean)) {
    const [k, ...v] = pair.split("=");
    jar.set(k!, v.join("="));
  }
  for (const sc of headers?.getSetCookie() ?? []) {
    const [nameValue] = sc.split(";");
    const [name, ...rest] = nameValue!.split("=");
    const value = rest.join("=");
    if (value === "" || /Max-Age=0/i.test(sc)) jar.delete(name!);
    else jar.set(name!, value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
};

const withCookie = (cookie: string): Headers => new Headers({ cookie });

const auditRows = async (action: string) =>
  platform.auditEvent.findMany({
    where: { tenantId, action },
    orderBy: { createdAt: "asc" },
  });

const memberSessionCookieName = () =>
  // src/config sessionCookieName("member") — read via the auth options
  // to avoid importing config into the test.
  (auth.options.advanced?.cookies as { session_token?: { name?: string } }).session_token!.name!;

/** Current TOTP code for the user, the way the plugin itself would compute it. */
const currentTotp = async (): Promise<string> => {
  const row = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
  const secret = await symmetricDecrypt({ key: process.env["BETTER_AUTH_SECRET"]!, data: row.secret });
  const { code } = await auth.api.generateTOTP({ body: { secret } });
  return code;
};

const sessionRowFor = async (cookie: string) => {
  const s = await auth.api.getSession({ headers: withCookie(cookie) });
  expect(s).not.toBeNull();
  return platform.session.findUniqueOrThrow({ where: { id: s!.session.id } });
};

// The step-up spends its budget through `allowStrict` since slice 84, whose
// in-process floor counts even on the harness's no-op limiter; this file
// steps one member up more than six times in ten minutes on purpose.
beforeEach(() => resetLocalLimiter());

beforeAll(async () => {
  await auth.api.signUpEmail({ body: { email, password, name: "MFA Test" } });
  // Sign-up's answer names nobody (slice 58, src/auth/sign-up-answer.ts).
  userId = (await platform.user.findUniqueOrThrow({ where: { email } })).id;
  await platform.user.update({ where: { id: userId }, data: { emailVerified: true } });
  const t = await provisionTenant({ name: `MFA ${run}`, slug: `mfa-${run}`, ownerUserId: userId });
  tenantId = t.tenantId;
  memberId = t.ownerMemberId;
});

afterAll(async () => {
  // beforeAll threw before tenantId was assigned (e.g. an unseeded
  // catalog): there is nothing tenant-scoped to clean, and running the
  // deletes would hand Prisma undefined filters it silently DROPS —
  // the 2026-08-31 dev-DB wipe. The platform client's undefined-where
  // guard is the belt; this is the per-hook belt.
  if (tenantId === undefined) {
    // …but the USER may exist (beforeAll signs up and verifies it before
    // provisioning), and `email` is always defined, so it goes regardless.
    await platform.user.deleteMany({ where: { email } });
    await platform.$disconnect();
    await runtimeClient.$disconnect();
    return;
  }
  await platform.memberInvite.deleteMany({ where: { tenantId } });
  await platform.memberRole.deleteMany({ where: { tenantId } });
  await platform.rolePermission.deleteMany({ where: { tenantId } });
  await platform.role.deleteMany({ where: { tenantId } });
  await platform.member.deleteMany({ where: { tenantId } });
  await platform.tenantKey.deleteMany({ where: { tenantId } });
  await platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({ where: { tenantId } });
  });
  await platform.tenant.delete({ where: { id: tenantId } });
  await platform.user.deleteMany({ where: { id: userId } });
  await platform.$disconnect();
  await runtimeClient.$disconnect();
});

describe("hook bodies: fan-out per ACTIVE membership, request context on the row", () => {
  it("login_succeeded lands in the tenant log as the member, with requestId/ip/userAgent", async () => {
    const n = await withRequestContext(
      { requestId: `req-${run}`, ip: "203.0.113.7", userAgent: "vitest" },
      () => onLoginSucceeded(userId, "password"),
    );
    expect(n).toBe(1);
    const rows = await auditRows("auth.login_succeeded");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "MEMBER",
      actorId: memberId,
      targetType: "member",
      targetId: memberId,
      visibility: "TENANT",
      requestId: `req-${run}`,
      ip: "203.0.113.7",
      userAgent: "vitest",
      metadata: { method: "password" },
    });
  });

  it("login_failed is a SYSTEM-actor row (nobody authenticated) targeting the member", async () => {
    await recordForUserMemberships(userId, "auth.login_failed", {
      actor: "system",
      metadata: { reason: "invalid_email_or_password" },
    });
    const rows = await auditRows("auth.login_failed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "SYSTEM", actorId: null, targetId: memberId });
    // Outside any request scope: NULL request fields, never a crash.
    expect(rows[0]!.requestId).toBeNull();
  });

  it("a SUSPENDED membership receives nothing", async () => {
    await platform.member.update({ where: { id: memberId }, data: { status: "SUSPENDED" } });
    try {
      expect(await onMfaChanged(userId, true)).toBe(0);
      expect(await auditRows("auth.mfa_enabled")).toHaveLength(0);
    } finally {
      await platform.member.update({ where: { id: memberId }, data: { status: "ACTIVE" } });
    }
  });
});

describe("wired hooks on the real Better Auth paths", () => {
  let cookie = "";
  let backupCodes: string[] = [];

  it("password-only sign-in → login_succeeded(password); mfaVerifiedAt stays NULL", async () => {
    const before = (await auditRows("auth.login_succeeded")).length;
    const { headers } = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    cookie = cookieJar(headers);
    expect(cookie).toContain(memberSessionCookieName());

    const rows = await auditRows("auth.login_succeeded");
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)!.metadata).toEqual({ method: "password" });

    const row = await sessionRowFor(cookie);
    expect(row.plane).toBe("MEMBER");
    expect(row.mfaVerifiedAt).toBeNull();
  });

  it("wrong password → login_failed for the existing account; unknown email → nothing", async () => {
    const before = (await auditRows("auth.login_failed")).length;
    await expect(
      auth.api.signInEmail({ body: { email, password: "definitely-not-it-123" } }),
    ).rejects.toThrow();
    const rows = await auditRows("auth.login_failed");
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ actorType: "SYSTEM", targetId: memberId });
    expect(String((rows.at(-1)!.metadata as { reason: string }).reason)).not.toContain(password);

    await expect(
      auth.api.signInEmail({ body: { email: `nobody-${run}@test.invalid`, password } }),
    ).rejects.toThrow();
    expect(await auditRows("auth.login_failed")).toHaveLength(before + 1);
  });

  it("step-up before enrolment is refused (not_enrolled)", async () => {
    const r = await verifyStepUpWithHeaders("000000", withCookie(cookie));
    expect(r).toEqual({ ok: false, reason: "not_enrolled" });
  });

  it("enrol TOTP: enable + verify → mfa_enabled once, session refreshed with mfaVerifiedAt", async () => {
    const enrolling = await auth.api.enableTwoFactor({ body: { password }, headers: withCookie(cookie) });
    backupCodes = "backupCodes" in enrolling ? enrolling.backupCodes : [];
    const pending = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    expect(pending.verified).toBe(false); // enrolment is pending until the first verify

    // Somebody else with the password, in on it alone, and a mark that would
    // let the password in without a code from here on.
    const { headers: theirs } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const elsewhere = withCookie(cookieJar(theirs));
    expect(await auth.api.getSession({ headers: elsewhere })).not.toBeNull();
    const mark = { identifier: `trust-device-${run}-enrol`, value: userId };
    await platform.verification.create({ data: { ...mark, expiresAt: new Date(Date.now() + 60 * 60_000) } });
    const loginsBefore = (await auditRows("auth.login_succeeded")).length;

    const code = await currentTotp();
    const { headers } = await auth.api.verifyTOTP({
      body: { code },
      headers: withCookie(cookie),
      returnHeaders: true,
    });
    cookie = cookieJar(headers, cookie); // the plugin rotates the session

    const user = await platform.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.twoFactorEnabled).toBe(true);
    expect((await platform.twoFactor.findUniqueOrThrow({ where: { userId } })).verified).toBe(true);

    const enabled = await auditRows("auth.mfa_enabled");
    expect(enabled).toHaveLength(1);
    expect(enabled[0]).toMatchObject({ actorType: "MEMBER", actorId: memberId });

    // Enrol-time verify is a fresh factor on the rotated session …
    const row = await sessionRowFor(cookie);
    expect(row.mfaVerifiedAt).not.toBeNull();
    // … but it is NOT a login: the count did not move on this path.
    expect(await auditRows("auth.login_succeeded")).toHaveLength(loginsBefore);

    // What was opened on the password alone is over; this browser stays in.
    expect(await auth.api.getSession({ headers: elsewhere })).toBeNull();
    expect(await platform.session.findMany({ where: { userId }, select: { id: true } })).toEqual([{ id: row.id }]);
    expect(await platform.verification.count({ where: mark })).toBe(0);
    // The console turns two-factor on for the same account, by the same plugin,
    // which has to speak before the library's own hook (`./factor-enrolled.ts`).
    const plugins = (platformAuth.options.plugins ?? []).map((p): string => p.id);
    expect(plugins).toContain("fortleva-factor-enrolled");
    expect(plugins.indexOf("fortleva-factor-enrolled")).toBeLessThan(plugins.indexOf("two-factor"));
  });

  it("a lost phone: a backup code finishes a sign-in as the app's code does, and is used up by it", async () => {
    /** The password step alone: what the browser holds while it is asked for a code. */
    const asked = async () => {
      const { headers } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
      return withCookie(cookieJar(headers));
    };
    const [code] = backupCodes;
    const before = (await auditRows("auth.login_succeeded")).length;

    const { headers } = await auth.api.verifyBackupCode({
      body: { code: code! },
      headers: await asked(),
      returnHeaders: true,
    });
    // As good as the app's: whoever is in on one can replace the lost phone.
    expect((await sessionRowFor(cookieJar(headers))).mfaVerifiedAt).not.toBeNull();
    const logins = await auditRows("auth.login_succeeded");
    expect(logins).toHaveLength(before + 1);
    expect(logins.at(-1)!.metadata).toEqual({ method: "backup_code" });

    const again = await auth.api.verifyBackupCode({ body: { code: code! }, headers: await asked() }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(again).toBeInstanceOf(APIError);
    // The name the sign-in page reads (`src/lib/second-step.ts`).
    expect((again as APIError).body?.code).toBe("INVALID_BACKUP_CODE");
    expect(await auditRows("auth.login_succeeded")).toHaveLength(before + 1);
  });

  it("2FA sign-in: challenge (no session, no event) → verify-totp → login_succeeded(totp) + fresh mfaVerifiedAt", async () => {
    const before = (await auditRows("auth.login_succeeded")).length;
    const others = await platform.session.findMany({ where: { userId }, select: { id: true } });
    const first = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    expect((first.response as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
    const challenge = cookieJar(first.headers);
    expect(challenge).not.toContain(memberSessionCookieName());
    expect(await auditRows("auth.login_succeeded")).toHaveLength(before);

    const { headers } = await auth.api.verifyTOTP({
      body: { code: await currentTotp() },
      headers: withCookie(challenge),
      returnHeaders: true,
    });
    cookie = cookieJar(headers);
    expect(cookie).toContain(memberSessionCookieName());

    const rows = await auditRows("auth.login_succeeded");
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)!.metadata).toEqual({ method: "totp" });

    const row = await sessionRowFor(cookie);
    expect(row.mfaVerifiedAt).not.toBeNull();
    // The endpoint that turns two-factor on finishes a sign-in as well, and
    // that ends nobody else's.
    expect(others.length).toBeGreaterThan(0);
    expect(await platform.session.count({ where: { userId } })).toBe(others.length + 1);
  });

  it("verifyStepUp: wrong code → invalid_code and no stamp change; right code → stamps now", async () => {
    // Age the stamp so the update is observable.
    const s = await auth.api.getSession({ headers: withCookie(cookie) });
    const stale = new Date(Date.now() - 60 * 60_000);
    // Due for renewal as well, which the library calls a new session.
    const due = new Date(Date.now() + 5 * 24 * 60 * 60_000);
    await platform.session.update({ where: { id: s!.session.id }, data: { mfaVerifiedAt: stale, expiresAt: due } });
    const signedIn = await platform.session.count({ where: { userId } });
    expect(signedIn).toBeGreaterThan(1);

    const bad = await verifyStepUpWithHeaders("000000", withCookie(cookie));
    expect(bad).toEqual({ ok: false, reason: "invalid_code" });
    expect((await sessionRowFor(cookie)).mfaVerifiedAt?.getTime()).toBe(stale.getTime());

    const good = await verifyStepUpWithHeaders(await currentTotp(), withCookie(cookie));
    expect(good.ok).toBe(true);
    const after = (await sessionRowFor(cookie)).mfaVerifiedAt!;
    expect(after.getTime()).toBeGreaterThan(stale.getTime());
    expect(Date.now() - after.getTime()).toBeLessThan(30_000);
    expect((await sessionRowFor(cookie)).expiresAt.getTime()).toBeGreaterThan(due.getTime());
    // Nobody else's sign-in ends with it.
    expect(await platform.session.count({ where: { userId } })).toBe(signedIn);
    // Step-up is not a login.
    expect((await auditRows("auth.login_succeeded")).at(-1)!.metadata).toEqual({ method: "totp" });
    // Session round-trips the stamp through Better Auth (additionalField).
    const again = await auth.api.getSession({ headers: withCookie(cookie) });
    expect((again!.session as { mfaVerifiedAt?: Date }).mfaVerifiedAt).toBeInstanceOf(Date);
  });

  it("a wrong step-up code writes mfa_verification_failed, attributed to the member", async () => {
    // The highest-signal auth failure there is: at the code prompt the
    // caller has already passed the password. It was recorded nowhere
    // until 2026-09-11. Emitted from src/auth/step-up.ts rather than the
    // plugin's after-hook, because only that layer knows WHO — better
    // auth's verifyTwoFactor resolves the session into a local and never
    // puts it on the request context.
    const before = (await auditRows("auth.mfa_verification_failed")).length;

    const bad = await verifyStepUpWithHeaders("000000", withCookie(cookie));
    expect(bad).toEqual({ ok: false, reason: "invalid_code" });

    const rows = await auditRows("auth.mfa_verification_failed");
    expect(rows).toHaveLength(before + 1);
    const row = rows.at(-1)!;
    // A step-up failure comes from a session that HAS authenticated, so
    // the member is the actor — unlike auth.login_failed, which is SYSTEM
    // because nobody had.
    expect(row.actorType).toBe("MEMBER");
    expect(row.actorId).not.toBeNull();
    expect(row.metadata).toEqual({ method: "totp", reason: "invalid_code", stage: "step_up" });
    expect(row.visibility).toBe("TENANT");
  });

  it("a failed step-up does not also count as a login", async () => {
    // The two trails must stay separable: a wrong code is not a sign-in
    // attempt, and conflating them would hide the one that matters.
    const logins = (await auditRows("auth.login_succeeded")).length;
    const failures = (await auditRows("auth.login_failed")).length;
    await verifyStepUpWithHeaders("000000", withCookie(cookie));
    expect(await auditRows("auth.login_succeeded")).toHaveLength(logins);
    expect(await auditRows("auth.login_failed")).toHaveLength(failures);
  });

  it("verifyStepUp without a session → no_session", async () => {
    expect(await verifyStepUpWithHeaders("123456", new Headers())).toEqual({
      ok: false,
      reason: "no_session",
    });
  });

  it("too many wrong codes in a day end the sign-in they came from, and no other", async () => {
    const asked = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const { headers } = await auth.api.verifyTOTP({
      body: { code: await currentTotp() },
      headers: withCookie(cookieJar(asked.headers)),
      returnHeaders: true,
    });
    const stolen = withCookie(cookieJar(headers));
    const { id } = await sessionRowFor(cookieJar(headers));
    const signedIn = await platform.session.count({ where: { userId } });

    // A day's worth, all but one, over as many ten minutes as they took.
    const { limit } = RATE_LIMIT_POLICIES["auth.step_up_wrong"];
    for (let n = 1; n < limit; n++) expect(await allowStrict("auth.step_up_wrong", id)).toBe(true);
    expect(await verifyStepUpWithHeaders("000000", stolen)).toEqual({ ok: false, reason: "invalid_code" });
    // A right one is not counted, and does not wipe out the wrong ones either.
    expect((await verifyStepUpWithHeaders(await currentTotp(), stolen)).ok).toBe(true);
    // Nor is a refusal that no code could have changed: a reset done by halves,
    // the factor's row gone and the account still marked as having one.
    const factor = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    await platform.twoFactor.delete({ where: { userId } });
    try {
      for (const code of ["000000", "abcde-fghij"]) {
        expect(await verifyStepUpWithHeaders(code, stolen)).toEqual({ ok: false, reason: "invalid_code" });
      }
    } finally {
      await platform.twoFactor.create({ data: factor });
    }
    const refused = (await auditRows("auth.mfa_verification_failed")).slice(-3).map((row) => row.metadata);
    expect(refused).toEqual([
      { method: "totp", reason: "invalid_code", stage: "step_up" },
      { method: "totp", reason: "totp_not_enabled", stage: "step_up" },
      { method: "backup_code", reason: "backup_codes_not_enabled", stage: "step_up" },
    ]);

    // One too many, and the database would not end it: a wrong code like the
    // others, and the log claims nothing that did not happen.
    const broken = vi.spyOn(runtimeClient.session, "deleteMany").mockRejectedValueOnce(new Error("no connection"));
    try {
      expect(await verifyStepUpWithHeaders("000000", stolen)).toEqual({ ok: false, reason: "invalid_code" });
      expect(broken).toHaveBeenCalledOnce();
    } finally {
      broken.mockRestore();
    }
    expect((await auditRows("auth.mfa_verification_failed")).at(-1)!.metadata).not.toHaveProperty("sessionEnded");

    expect(await verifyStepUpWithHeaders("000000", stolen)).toEqual({ ok: false, reason: "no_session" });
    expect(await auth.api.getSession({ headers: stolen })).toBeNull();
    expect(await platform.session.count({ where: { userId } })).toBe(signedIn - 1);
    // Who was signed out by it, and why, stands in the workspace's own log.
    expect((await auditRows("auth.mfa_verification_failed")).at(-1)).toMatchObject({
      actorId: memberId,
      metadata: { method: "totp", reason: "invalid_code", stage: "step_up", sessionEnded: true },
    });
  });

  it("change-password → password_changed(change), no secrets in metadata", async () => {
    await auth.api.changePassword({
      body: { currentPassword: password, newPassword: changedPassword, revokeOtherSessions: false },
      headers: withCookie(cookie),
    });
    const rows = await auditRows("auth.password_changed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "MEMBER", actorId: memberId, metadata: { via: "change" } });
    expect(JSON.stringify(rows[0]!.metadata)).not.toContain(changedPassword);
  });

  /**
   * SLICE 83, PROVEN ON THE LIVE GUARD rather than the pure policy: a
   * MEMBER's factor cannot be read, swapped, removed or reissued with a
   * session and the right password — even straight after a step-up, the
   * stamp a member's own sudo leaves behind. Until slice 83 all four
   * answered a member, because the policy (`src/auth/factor-policy.ts`)
   * said "allow" to anyone the guard did not mark a SUPERADMIN, and each
   * would have passed the vault's step-up for whoever held the password.
   */
  it("a member's factor cannot be read, swapped, removed or reissued with the password — even after a step-up", async () => {
    const fresh = await verifyStepUpWithHeaders(await currentTotp(), withCookie(cookie));
    expect(fresh.ok).toBe(true);
    const before = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    const auditBefore = (await auditRows("auth.mfa_disabled")).length + (await auditRows("auth.mfa_enabled")).length;

    const body = { password: changedPassword };
    const headers = withCookie(cookie);
    const frozen = "This account's second factor cannot be changed from here.";
    const attempts: ReadonlyArray<readonly [string, () => Promise<unknown>, string]> = [
      ["get-totp-uri", () => auth.api.getTOTPURI({ body, headers }), frozen],
      [
        "enable",
        () => auth.api.enableTwoFactor({ body, headers }),
        "A second factor is already enrolled and cannot be replaced from here.",
      ],
      ["disable", () => auth.api.disableTwoFactor({ body, headers }), frozen],
      [
        "generate-backup-codes",
        () => auth.api.generateBackupCodes({ body, headers }),
        "Verify your current authenticator code first.",
      ],
    ];
    for (const [name, call, message] of attempts) {
      // OUR refusal (the guard's own words), not one of Better Auth's: each
      // would succeed for this session and password without the guard —
      // the reissue below proves both are good.
      const error = await call().then(
        () => null,
        (e: unknown) => e,
      );
      expect(error, name).toBeInstanceOf(APIError);
      expect((error as APIError).status, name).toBe("FORBIDDEN");
      expect((error as APIError).message, name).toBe(message);
    }

    // Nothing moved: the same secret, the same codes, still enrolled, no
    // session rotated (disable and enable-with-skip would rotate it).
    const after = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    expect(after).toMatchObject({ id: before.id, secret: before.secret, backupCodes: before.backupCodes, verified: true });
    expect((await platform.user.findUniqueOrThrow({ where: { id: userId } })).twoFactorEnabled).toBe(true);
    expect(await auth.api.getSession({ headers })).not.toBeNull();
    expect((await auditRows("auth.mfa_disabled")).length + (await auditRows("auth.mfa_enabled")).length).toBe(auditBefore);
  });

  it("the reissue action's door still opens for a member: a live code, then the marker, then the password", async () => {
    // What `/account`'s reissue does (backup-codes-actions.ts), so the
    // rule above did not lock members out of the one factor change they
    // are offered.
    const fresh = await verifyStepUpWithHeaders(await currentTotp(), withCookie(cookie));
    expect(fresh.ok).toBe(true);
    const before = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });

    const result = await runWithReissueIntent(() =>
      auth.api.generateBackupCodes({ body: { password: changedPassword }, headers: withCookie(cookie) }),
    );
    expect((result as { backupCodes?: string[] }).backupCodes).toHaveLength(10);

    const after = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    expect(after.secret).toBe(before.secret);
    expect(after.backupCodes).not.toBe(before.backupCodes);
  });

  it("a live session cannot check codes against the factor outside the step-up — not even the right code", async () => {
    // Slice 83's security review: with a session, Better Auth counts no
    // attempts, so this was a code oracle to a stolen session alone. The
    // RIGHT code, so a check that slipped through would answer 200. (No
    // stamp to watch: a session-mode check of an enrolled factor creates
    // no session, and only a created one is stamped — the refusal is the
    // whole proof.)
    //
    // AND WITH THE COOKIE VALUE QUOTED (the fix-pass review's HIGH):
    // better-call unquotes `name="<token>.<sig>"`, and the guard's own
    // parser did not, so the guard saw no session where the endpoint saw a
    // live one and the refusal never ran. The guard now reads the cookie
    // through Better Auth's `getSignedCookie`, which these cases pin.
    const name = memberSessionCookieName();
    const quoted = cookie
      .split("; ")
      .map((pair) => (pair.startsWith(`${name}=`) ? `${name}="${pair.slice(name.length + 1)}"` : pair))
      .join("; ");
    expect(quoted).toContain(`${name}="`);

    const message = "Confirm your code through the step-up form.";
    const checks: ReadonlyArray<readonly [string, () => Promise<unknown>, string]> = [
      ["verify-totp", async () => auth.api.verifyTOTP({ body: { code: await currentTotp() }, headers: withCookie(cookie) }), message],
      ["verify-backup-code", () => auth.api.verifyBackupCode({ body: { code: "AAAAA-BBBBB" }, headers: withCookie(cookie) }), message],
      ["verify-totp, quoted cookie", async () => auth.api.verifyTOTP({ body: { code: await currentTotp() }, headers: withCookie(quoted) }), message],
      [
        "get-totp-uri, quoted cookie",
        () => auth.api.getTOTPURI({ body: { password: changedPassword }, headers: withCookie(quoted) }),
        "This account's second factor cannot be changed from here.",
      ],
    ];
    for (const [label, call, expected] of checks) {
      const error = await call().then(
        () => null,
        (e: unknown) => e,
      );
      expect(error, label).toBeInstanceOf(APIError);
      expect((error as APIError).status, label).toBe("FORBIDDEN");
      expect((error as APIError).message, label).toBe(expected);
    }

    // The step-up itself — the same check inside its marker — still works.
    expect((await verifyStepUpWithHeaders(await currentTotp(), withCookie(cookie))).ok).toBe(true);
  });

  it("a session that survived a half-applied reset cannot plant a factor: the user's flag still says enrolled", async () => {
    // The security review's low: the guard once asked only the factor
    // ROW. Delete the row and leave `two_factor_enabled` set — the
    // database recovery's first statement without its second — and
    // `enable` with the password would have created a row of the caller's
    // choosing, which the step-up would then accept.
    const row = await platform.twoFactor.findUniqueOrThrow({ where: { userId } });
    await platform.twoFactor.delete({ where: { id: row.id } });
    try {
      const error = await auth.api.enableTwoFactor({ body: { password: changedPassword }, headers: withCookie(cookie) }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(APIError);
      expect((error as APIError).message).toBe("A second factor is already enrolled and cannot be replaced from here.");
      expect(await platform.twoFactor.count({ where: { userId } })).toBe(0);
    } finally {
      // Put the factor back as it was, for the cases after this one —
      // clearing first, so a regression that DID create a row fails on the
      // assertion above rather than on a unique-key error here.
      await platform.twoFactor.deleteMany({ where: { userId } });
      await platform.twoFactor.create({ data: row });
    }
  });
});

describe("a member-plane RESET (C30) is audited, and cleans up only what it should", () => {
  /**
   * Last in the file on purpose: a reset ends every session this user holds.
   * The link is planted through the instance's own adapter, which stores it
   * the way the live endpoint does (`pwreset#…`, the storeIdentifier override)
   * — the request half and its mail are `member-recovery.dbtest.ts`'s.
   */
  it("reset → password_changed(reset) as the member; other links and sign-ins in flight die, trusted devices do not", async () => {
    const { internalAdapter } = await auth.$context;
    const hour = new Date(Date.now() + 60 * 60 * 1000);
    const used = `usedtoken${run}`;
    const older = `oldertoken${run}`;
    await internalAdapter.createVerificationValue({ identifier: `reset-password:${older}`, value: userId, expiresAt: hour });
    await internalAdapter.createVerificationValue({ identifier: `reset-password:${used}`, value: userId, expiresAt: hour });
    // What shares the table under the same user id (Better Auth's own shapes).
    const challenge = `2fa-${run}challenge0000`;
    const device = `trust-device-${run}device00000000000000000`;
    await platform.verification.create({ data: { identifier: challenge, value: userId, expiresAt: hour } });
    await platform.verification.create({ data: { identifier: device, value: userId, expiresAt: hour } });
    const before = (await auditRows("auth.password_changed")).length;
    try {
      const newPassword = `reset-${randomUUID()}`;
      await auth.api.resetPassword({ body: { token: used, newPassword } });

      const rows = await auditRows("auth.password_changed");
      expect(rows).toHaveLength(before + 1);
      expect(rows.at(-1)).toMatchObject({ actorType: "MEMBER", actorId: memberId, metadata: { via: "reset" } });
      expect(JSON.stringify(rows.at(-1)!.metadata)).not.toContain(newPassword);

      // The OTHER link and the pending challenge are gone; the device stays.
      const left = await platform.verification.findMany({ where: { value: userId }, select: { identifier: true } });
      expect(left.map((r) => r.identifier)).toEqual([device]);
      expect(await platform.session.count({ where: { userId } })).toBe(0);
    } finally {
      await platform.verification.deleteMany({ where: { value: userId } });
    }
  });
});

import { randomBytes } from "node:crypto";

import { AUDIT_EVENTS } from "@/audit/catalog";
import { platformAuditRow } from "@/audit/platform-record";
import { endSessions } from "@/auth/end-sessions";
import { MEMBER_RESET_TTL_SECONDS } from "@/auth/recovery-policy";
import { resetLinksOf, storedResetIdentifierOf } from "@/auth/reset-identifier";
import { lockTimeoutSetting, withPlatform } from "@/db";
import type { Prisma } from "@/generated/prisma/client";

import type { FoundPerson, RecoveryRefusal } from "./account-recovery-policy";
import { normaliseOpsAddress } from "./reset-ops-password-policy";

/**
 * THE OPERATOR LETS SOMEBODY BACK IN (C118; RUNBOOK §8), for the cases the app
 * itself cannot reach: a sole owner, the console's own account, a member of
 * several workspaces, and anybody at all while no mail goes out. Run through
 * `scripts/reset-two-factor.ts` and `scripts/new-password-link.ts`, by nothing
 * in the product (`src/db/import-boundary.test.ts`).
 *
 * Each does one thing in one transaction, writes its audit row in it, and can be
 * asked first what it would do (`dryRun`: read-only, and audited by the seam
 * like every read through it). A refusal changes nothing.
 *
 * TWO-FACTOR AND THE PASSWORD ARE NEVER DONE TOGETHER. Each of them alone keeps
 * a thief who has the other out, and one command for both would be the one
 * command that hands an account over.
 */

type Refused = { readonly ok: false; readonly refusal: RecoveryRefusal };
type Request = { readonly email: string; readonly reason: string; readonly dryRun: boolean };

/** Thrown to roll back; never escapes this module. */
class RecoveryRefused extends Error {
  constructor(readonly refusal: RecoveryRefusal) {
    super(`refused: ${refusal}`);
  }
}

const TX_TIMEOUT_MS = 15_000;

/** One operator's job: a read when it is only asked about, one transaction when it is done, a refusal as an answer. */
async function asOperator<T extends { readonly ok: true }>(
  job: string,
  request: Request,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T | Refused> {
  const refusedAs = (error: unknown): Refused => {
    if (error instanceof RecoveryRefused) return { ok: false, refusal: error.refusal };
    throw error;
  };
  const reason = `${request.dryRun ? "(only looked) " : ""}${request.reason.trim()}`;
  const opts = { readOnly: request.dryRun, timeoutMs: TX_TIMEOUT_MS };
  // A refused look is still a look, and the seam writes it down as it does
  // every read; a refused change is thrown through it, which rolls it back.
  if (request.dryRun) return withPlatform({ type: "system", job }, reason, (tx) => work(tx).catch(refusedAs), opts);
  return withPlatform({ type: "system", job }, reason, work, opts).catch(refusedAs);
}

/** The account at this address and whose it is, its row held until the transaction ends when something will be written. */
async function findPerson(tx: Prisma.TransactionClient, request: Request) {
  const email = normaliseOpsAddress(request.email);
  if (!request.dryRun) {
    // NO KEY UPDATE, and a bound on the wait: `./reset-ops-password` says why.
    await tx.$queryRaw`SELECT set_config('lock_timeout', ${lockTimeoutSetting(5000)}, true)`;
    await tx.$queryRaw`SELECT 1 FROM "user" WHERE email = ${email} FOR NO KEY UPDATE`;
  }
  const user = await tx.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, emailVerified: true, platformRole: true, twoFactorEnabled: true },
  });
  if (!user) throw new RecoveryRefused("no_such_user");
  const memberships = await tx.member.findMany({
    where: { userId: user.id },
    select: { id: true, tenantId: true, status: true, tenant: { select: { name: true } } },
    orderBy: { id: "asc" },
  });
  const person: FoundPerson = {
    name: user.name,
    email: user.email,
    console: Boolean(user.platformRole),
    twoFactor: user.twoFactorEnabled,
    workspaces: memberships.map((m) => ({ name: m.tenant.name, suspended: m.status === "SUSPENDED" })),
  };
  return { user, memberships, person };
}

type Memberships = Awaited<ReturnType<typeof findPerson>>["memberships"];

/**
 * What was done to one of its members, in the log of each of their workspaces: by
 * nobody it knows, so as SYSTEM. No page shows that log yet; the workspace's own
 * data export holds it.
 */
async function tellWorkspaces(
  tx: Prisma.TransactionClient,
  memberships: Memberships,
  action: "member.two_factor_reset" | "member.password_link_made",
  metadata: Prisma.InputJsonObject,
): Promise<void> {
  for (const member of memberships) {
    await tx.auditEvent.create({
      data: {
        tenantId: member.tenantId,
        actorType: "SYSTEM",
        action,
        targetType: "Member",
        targetId: member.id,
        metadata: { via: "operator", ...metadata },
        visibility: AUDIT_EVENTS[action].visibility,
      },
      select: { id: true },
    });
  }
}

export type TwoFactorReset = {
  readonly ok: true;
  readonly person: FoundPerson;
  readonly signIns: number;
  /** Links to a new password that nobody had used. */
  readonly links: number;
};

/**
 * TWO-FACTOR REMOVED, for an authenticator lost together with its backup codes:
 * what an owner does for a teammate in the app (`src/auth/member-reset.ts`), for
 * whoever no owner can do it for. The factor AND the flag, since sign-in reads the
 * flag: the row alone would lock the account for good (`src/auth/factor-guard.ts`).
 * So a flag that was left without its row can be put right here too, and a row left
 * without its flag; only an account that has neither is refused.
 *
 * ITS UNUSED LINKS TO A NEW PASSWORD GO WITH IT. Until the person has set
 * two-factor up again, such a link is the whole account to whoever holds one, and
 * nobody here can tell who asked for it.
 *
 * Every workspace of theirs has it in its own log, as it has when an owner does it.
 */
export function resetTwoFactor(request: Request): Promise<TwoFactorReset | Refused> {
  return asOperator("reset-two-factor", request, async (tx): Promise<TwoFactorReset> => {
    const { user, memberships, person } = await findPerson(tx, request);
    const factors = await tx.twoFactor.count({ where: { userId: user.id } });
    if (!user.twoFactorEnabled && factors === 0) throw new RecoveryRefused("no_two_factor");
    if (request.dryRun) {
      return {
        ok: true,
        person,
        signIns: await tx.session.count({ where: { userId: user.id } }),
        links: await tx.verification.count({ where: resetLinksOf(user.id) }),
      };
    }

    await tx.twoFactor.deleteMany({ where: { userId: user.id } });
    await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false }, select: { id: true } });
    const signIns = await endSessions(tx, user.id, null);
    const { count: links } = await tx.verification.deleteMany({ where: resetLinksOf(user.id) });
    await tx.auditEvent.create({
      data: platformAuditRow({
        action: "platform.two_factor_reset",
        actorUserId: null,
        targetType: "user",
        targetId: user.id,
        metadata: { via: "operator", sessionsEnded: signIns, resetLinksRevoked: links },
      }),
      select: { id: true },
    });
    await tellWorkspaces(tx, memberships, "member.two_factor_reset", { sessionsEnded: signIns });
    return { ok: true, person, signIns, links };
  });
}

export const PASSWORD_LINK_MINUTES = MEMBER_RESET_TTL_SECONDS / 60;

export type PasswordLink = {
  readonly ok: true;
  readonly person: FoundPerson;
  /** The page's path with its one-time token, or null when it was only asked about. Nothing else ever holds it. */
  readonly path: string | null;
};

/**
 * THE LINK "FORGOT YOUR PASSWORD?" WOULD HAVE MAILED, handed to the operator
 * instead: stored as the app stores its own (hashed, `src/auth/reset-identifier.ts`),
 * good once and for an hour, and everything that using one does is the app's own
 * doing. So the operator never knows or chooses anybody's password. The links made
 * before it stop working: of several, one is in the wrong hands or nobody's. Each
 * workspace of theirs has in its own log that one was made.
 *
 * NOT FOR THE CONSOLE'S ACCOUNT, whose password no link may set (C30), and not
 * for an address nobody has confirmed, which using the link would confirm.
 *
 * The hour is counted from the DATABASE's clock, which is the server's: the
 * operator's own may be wrong.
 */
export function makePasswordLink(request: Request): Promise<PasswordLink | Refused> {
  return asOperator("new-password-link", request, async (tx): Promise<PasswordLink> => {
    const { user, memberships, person } = await findPerson(tx, request);
    if (person.console) throw new RecoveryRefused("console_account");
    if (!user.emailVerified) throw new RecoveryRefused("unconfirmed");
    if (request.dryRun) return { ok: true, person, path: null };

    const token = randomBytes(24).toString("base64url");
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    if (!clock) throw new Error("the database did not say what time it is");
    await tx.verification.deleteMany({ where: resetLinksOf(user.id) });
    await tx.verification.create({
      data: {
        identifier: storedResetIdentifierOf(token),
        value: user.id,
        expiresAt: new Date(clock.now.getTime() + MEMBER_RESET_TTL_SECONDS * 1000),
      },
      select: { id: true },
    });
    await tx.auditEvent.create({
      data: platformAuditRow({
        action: "platform.password_link_made",
        actorUserId: null,
        targetType: "user",
        targetId: user.id,
        metadata: { via: "operator", minutes: PASSWORD_LINK_MINUTES },
      }),
      select: { id: true },
    });
    await tellWorkspaces(tx, memberships, "member.password_link_made", { minutes: PASSWORD_LINK_MINUTES });
    return { ok: true, person, path: `/reset-password/${token}` };
  });
}

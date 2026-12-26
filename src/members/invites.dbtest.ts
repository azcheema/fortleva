import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MemberActor } from "@/authz/authorize";
import { AuthzError } from "@/authz/errors";
import { MEMBER_INVITED_MAIL, MEMBER_JOINED_MAIL } from "@/notify/member-mail-keys";

import { reactivateMember, suspendMember } from "./admin";
import { noMfa, setupTenant, whileHeld } from "./dbtest-fixture";
import { INVITES_PER_DAY, INVITES_PER_HOUR, INVITES_PER_MEMBER_DAY } from "./invite-budget";
import { acceptInvite, createInvite, previewInvite } from "./invites";

/**
 * AN INVITATION IS A WAY IN (slice 144): what it takes to send one, how many
 * may go out, what its link still gives when somebody opens it, and who is told.
 */

const sent = vi.hoisted(() => [] as { to: string; text: string }[]);
vi.mock("@/mailer", async (original) => ({
  ...(await original<typeof import("@/mailer")>()),
  send: async (m: { to: string; text: string }) => {
    sent.push(m);
    return "sent";
  },
}));

let f: Awaited<ReturnType<typeof setupTenant>>;
/** A role with nothing protected in it, and all of which an admin holds. */
let reader: string;
/** The people who accept; their platform rows are this suite's to delete. */
const people: { id: string; email: string }[] = [];

const owner = () => f.seats.owner.actor;
const admin = () => f.seats.admin.actor;
const HOUR = 60 * 60_000;

async function person(): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const p = { id, email: `minv-${id.slice(0, 8)}@test.invalid` };
  await f.platform.user.create({ data: { ...p, name: p.email } });
  people.push(p);
  return p;
}

/** Invites as the page does, and returns the link's token as the mail carries it. */
async function invite(actor: MemberActor, email: string, roleIds: string[]): Promise<string> {
  const before = sent.length;
  await createInvite({ tenantId: f.tenantId, actor, email, roleIds });
  expect(sent).toHaveLength(before + 1);
  return sent.at(-1)!.text.match(/\/invite\/([A-Za-z0-9_-]+)/)![1]!;
}

const invited = (actor: MemberActor, email: string) => createInvite({ tenantId: f.tenantId, actor, email, roleIds: [reader] });

const accept = (token: string, p: { id: string; email: string }) =>
  acceptInvite({ token, userId: p.id, userEmail: p.email });

const pendingFor = (email: string) =>
  f.platform.memberInvite.count({ where: { tenantId: f.tenantId, email, status: "PENDING" } });

/** Who was mailed as an owner, by the kind of mail. */
const mailed = async (kind: string) =>
  (await f.platform.emailOutbox.findMany({ where: { tenantId: f.tenantId, kind }, select: { receiverId: true } })).map(
    (r) => r.receiverId,
  );

const rolesOf = async (userId: string) =>
  (
    await f.platform.memberRole.findMany({
      where: { tenantId: f.tenantId, member: { userId } },
      select: { roleId: true },
    })
  ).map((r) => r.roleId);

const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; reason?: string }) => e.code ?? e.reason);

async function role(name: string, ...codes: string[]): Promise<string> {
  const rows = await f.platform.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
  expect(rows).toHaveLength(codes.length);
  const { id } = await f.platform.role.create({ data: { tenantId: f.tenantId, name }, select: { id: true } });
  await f.platform.rolePermission.createMany({
    data: rows.map((c) => ({ tenantId: f.tenantId, roleId: id, permissionId: c.id, source: "TENANT_GRANT" as const })),
  });
  return id;
}

beforeAll(async () => {
  f = await setupTenant("minv");
  reader = await role("Reader", "member:view");
});

beforeEach(async () => {
  await f.platform.memberInvite.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.audit_maintenance', 'on', true)`;
    await tx.auditEvent.deleteMany({ where: { tenantId: f.tenantId } });
  });
});

afterAll(async () => {
  if (f === undefined) return;
  await f.platform.emailOutbox.deleteMany({ where: { tenantId: f.tenantId } });
  await f.platform.memberInvite.deleteMany({ where: { tenantId: f.tenantId } });
  const ids = people.map((p) => p.id);
  await f.platform.memberRole.deleteMany({ where: { tenantId: f.tenantId, member: { userId: { in: ids } } } });
  await f.platform.member.deleteMany({ where: { tenantId: f.tenantId, userId: { in: ids } } });
  await f.platform.user.deleteMany({ where: { id: { in: ids } } });
  await f.cleanup();
});

describe("sending one", () => {
  it("a role with a protected power takes a fresh code, and every owner is mailed; a plain one asks nothing and mails nobody", async () => {
    const to = `guarded-${randomUUID()}@test.invalid`;
    const roleIds = [f.roleId("employee"), f.roleId("manager")];
    const remedy = (actor: MemberActor) =>
      createInvite({ tenantId: f.tenantId, actor, email: to, roleIds }).then(
        () => "sent",
        (e: AuthzError) => `${e.reason}:${e.mfaRemedy}`,
      );
    const stale = new Date(Date.now() - 16 * 60_000);
    expect(await remedy(noMfa(f.seats.owner.memberId))).toBe("MFA_REQUIRED:enrol");
    expect(await remedy({ memberId: f.seats.owner.memberId, mfa: { enrolled: true, verifiedAt: stale } })).toBe(
      "MFA_REQUIRED:step_up",
    );
    expect(await pendingFor(to)).toBe(0);
    expect(await mailed(MEMBER_INVITED_MAIL)).toEqual([]);

    // The one who sent it is told too: they have to know when it was not them.
    expect(await remedy(owner())).toBe("sent");
    expect(await mailed(MEMBER_INVITED_MAIL)).toEqual([f.seats.owner.memberId]);

    await invite(noMfa(f.seats.owner.memberId), `plain-${randomUUID()}@test.invalid`, [f.roleId("employee")]);
    expect(await mailed(MEMBER_INVITED_MAIL)).toHaveLength(1);
  });

  it("a role that can do something the sender can't is refused in words, and goes on the record", async () => {
    const to = `beyond-${randomUUID()}@test.invalid`;
    expect(await code(createInvite({ tenantId: f.tenantId, actor: admin(), email: to, roleIds: [reader, f.roleId("owner")] }))).toBe(
      "INVITE_ROLE_BEYOND_YOURS",
    );
    expect(await pendingFor(to)).toBe(0);
    const [denied] = await f.audits("authz.escalation_denied");
    expect(denied).toMatchObject({ actorId: f.seats.admin.memberId, targetId: f.roleId("owner") });
    expect(denied!.metadata).toMatchObject({ rule: "grant_subset" });
    // What an admin does hold, they may give.
    await invite(admin(), to, [reader]);
  });

  it("somebody who is here already is not invited; a suspended member is said to be one", async () => {
    const email = async (memberId: string) =>
      (await f.platform.member.findUniqueOrThrow({ where: { id: memberId }, select: { user: { select: { email: true } } } })).user
        .email;
    const target = f.seats.employee.memberId;
    const again = async () =>
      code(createInvite({ tenantId: f.tenantId, actor: owner(), email: await email(target), roleIds: [reader] }));
    expect(await again()).toBe("MEMBER_ALREADY_HERE");
    await suspendMember({ tenantId: f.tenantId, actor: owner(), memberId: target });
    try {
      expect(await again()).toBe("MEMBER_SUSPENDED_HERE");
    } finally {
      await reactivateMember({ tenantId: f.tenantId, actor: owner(), memberId: target });
    }
  });

  it("sent again, the first link stops working, and the newer one says what they join as", async () => {
    const p = await person();
    const first = await invite(owner(), p.email, [f.roleId("employee")]);
    const second = await invite(owner(), p.email.toUpperCase(), [reader]);
    expect(await pendingFor(p.email)).toBe(1);
    expect((await previewInvite(first))?.status).toBe("REVOKED");
    expect(await code(accept(first, p))).toBe("FORBIDDEN");
    expect((await f.audits("member.invited")).map((a) => a.metadata)).toEqual([
      { email: p.email, roleCount: 1 },
      { email: p.email, roleCount: 1, replaced: 1 },
    ]);
    await accept(second, p);
    expect(await rolesOf(p.id)).toEqual([reader]);
  });

  describe("how many", () => {
    /** Rows of the log, as sending one leaves. */
    const plant = (n: number, action: string, memberId: string, ago: number) =>
      f.platform.auditEvent.createMany({
        data: Array.from({ length: n }, () => ({
          tenantId: f.tenantId,
          actorType: "MEMBER" as const,
          actorId: memberId,
          action,
          visibility: "TENANT" as const,
          createdAt: new Date(Date.now() - ago),
        })),
      });
    const send = (actor: MemberActor) =>
      code(createInvite({ tenantId: f.tenantId, actor, email: `many-${randomUUID()}@test.invalid`, roleIds: [reader] }));

    it("twenty an hour for one member, a hundred a day for the workspace, client people's counted with them", async () => {
      const mine = f.seats.owner.memberId;
      await plant(INVITES_PER_HOUR - 2, "member.invited", mine, 30 * 60_000);
      await plant(1, "contact.invited", mine, 30 * 60_000);
      // Older than an hour, and somebody else's: neither is this member's hour.
      await plant(3, "member.invited", mine, 2 * HOUR);
      await plant(3, "member.invited", f.seats.manager.memberId, 60_000);
      expect(await send(owner())).toBe("ok");
      expect(await send(owner())).toBe("INVITE_LIMITED");
      expect(await send(admin())).toBe("ok");

      const today = async () => f.platform.auditEvent.count({ where: { tenantId: f.tenantId, action: { endsWith: ".invited" } } });
      await plant(INVITES_PER_DAY - 1 - (await today()), "contact.invited", f.seats.manager.memberId, 20 * HOUR);
      await plant(5, "contact.invited", f.seats.manager.memberId, 25 * HOUR);
      expect(await send(admin())).toBe("ok");
      expect(await send(admin())).toBe("INVITE_LIMITED");
    });

    it("sixty a day for one member, which leaves the others theirs", async () => {
      await plant(INVITES_PER_MEMBER_DAY - 1, "member.invited", f.seats.owner.memberId, 5 * HOUR);
      await plant(3, "member.invited", f.seats.owner.memberId, 25 * HOUR);
      expect(await send(owner())).toBe("ok");
      expect(await send(owner())).toBe("INVITE_LIMITED");
      expect(await send(admin())).toBe("ok");
    });
  });

  it("sent twice at once to one address, one of the two still works", async () => {
    const p = await person();
    await Promise.all([invited(owner(), p.email), invited(admin(), p.email)]);
    expect(await pendingFor(p.email)).toBe(1);
    expect(await f.platform.memberInvite.count({ where: { tenantId: f.tenantId, email: p.email, status: "REVOKED" } })).toBe(1);
  });
});

describe("what its link still gives", () => {
  /** The link, dead: said before anybody makes an account for it, and refused if they come all the same. */
  const dead = async (token: string, p: { id: string; email: string }) => {
    expect((await previewInvite(token))?.status).toBe("REVOKED");
    expect(await code(accept(token, p))).toBe("FORBIDDEN");
    expect(await rolesOf(p.id)).toEqual([]);
  };

  it("nothing once its sender is suspended: withdrawn with them, on the record", async () => {
    const p = await person();
    const token = await invite(admin(), p.email, [reader]);
    const others = await invite(owner(), `kept-${randomUUID()}@test.invalid`, [reader]);
    const gone = await suspendMember({ tenantId: f.tenantId, actor: owner(), memberId: f.seats.admin.memberId });
    try {
      expect(gone.invites).toBe(1);
      expect(await pendingFor(p.email)).toBe(0);
      expect((await f.audits("member.invite_revoked")).map((a) => [a.actorId, a.metadata])).toEqual([
        [f.seats.owner.memberId, { email: p.email, reason: "inviter_suspended" }],
      ]);
      expect((await previewInvite(others))?.status).toBe("PENDING");
    } finally {
      await reactivateMember({ tenantId: f.tenantId, actor: owner(), memberId: f.seats.admin.memberId });
    }
    // And it stays so when they come back.
    await dead(token, p);
  });

  it("accepted and withdrawn at the same moment, it is one of the two, whichever came first", async () => {
    const suspend = () => suspendMember({ tenantId: f.tenantId, actor: owner(), memberId: f.seats.admin.memberId });
    const row = (email: string) => ({ tenantId: f.tenantId, email, status: "PENDING" as const });
    const p = await person();
    const q = await person();
    const early = await invite(admin(), p.email, [reader]);
    await invite(admin(), q.email, [reader]);
    // Withdrawn first, by whoever suspends its sender: nobody joins by it.
    const late = await whileHeld(
      (tx) => tx.memberInvite.updateMany({ where: row(p.email), data: { status: "REVOKED" } }),
      () => code(accept(early, p)),
    );
    expect(late).toBe("FORBIDDEN");
    expect(await rolesOf(p.id)).toEqual([]);
    // Accepted first: it is theirs, and not counted as one that was withdrawn.
    try {
      const gone = await whileHeld((tx) => tx.memberInvite.updateMany({ where: row(q.email), data: { status: "ACCEPTED" } }), suspend);
      expect(gone.invites).toBe(0);
      expect(await f.audits("member.invite_revoked")).toEqual([]);
    } finally {
      await reactivateMember({ tenantId: f.tenantId, actor: owner(), memberId: f.seats.admin.memberId });
    }
  });

  it("nothing once its sender could no longer send it, though nobody withdrew it", async () => {
    const p = await person();
    const token = await invite(admin(), p.email, [reader]);
    const seat = { tenantId: f.tenantId, memberId: f.seats.admin.memberId };
    // They may still invite, but not to this: the role can now do more than theirs.
    const more = await f.platform.permission.findUniqueOrThrow({ where: { code: "client:view_all" }, select: { id: true } });
    const inviter = await role("Invites only", "member:invite", "member:view");
    await f.platform.memberRole.deleteMany({ where: seat });
    await f.platform.memberRole.create({ data: { ...seat, roleId: inviter } });
    try {
      expect((await previewInvite(token))?.status).toBe("PENDING");
      const grown = { tenantId: f.tenantId, roleId: reader, permissionId: more.id };
      await f.platform.rolePermission.create({ data: { ...grown, source: "TENANT_GRANT" } });
      await dead(token, p);
      await f.platform.rolePermission.deleteMany({ where: grown });
      expect((await previewInvite(token))?.status).toBe("PENDING");
      // Or they may not invite at all.
      await f.platform.memberRole.deleteMany({ where: seat });
      await f.platform.memberRole.create({ data: { ...seat, roleId: reader } });
      await dead(token, p);
    } finally {
      await f.platform.memberRole.deleteMany({ where: seat });
      await f.platform.memberRole.create({ data: { ...seat, roleId: f.roleId("admin") } });
    }
    await accept(token, p);
    expect(await rolesOf(p.id)).toEqual([reader]);
  });

  it("the roles that are left of those it named; none left, nothing", async () => {
    const p = await person();
    const [a, b] = [await role("Short-lived", "member:view"), await role("Shorter", "member:view")];
    const token = await invite(owner(), p.email, [a, b, reader]);
    const drop = async (id: string) => {
      await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: id } });
      await f.platform.role.delete({ where: { id } });
    };
    await drop(a);
    await accept(token, p);
    expect((await rolesOf(p.id)).sort()).toEqual([b, reader].sort());

    const q = await person();
    const c = await role("Shortest", "member:view");
    const empty = await invite(owner(), q.email, [c]);
    await drop(c);
    await dead(empty, q);
  });
});

describe("joining", () => {
  it("mails every owner that somebody is in, once, and never the one who joined", async () => {
    const p = await person();
    const token = await invite(owner(), p.email, [f.roleId("owner")]);
    const { memberId } = await accept(token, p);
    expect(await mailed(MEMBER_JOINED_MAIL)).toEqual([f.seats.owner.memberId]);

    // Now an owner themself, they hear of the next one.
    const q = await person();
    await accept(await invite(owner(), q.email, [reader]), q);
    expect((await mailed(MEMBER_JOINED_MAIL)).sort()).toEqual([f.seats.owner.memberId, f.seats.owner.memberId, memberId].sort());
    await suspendMember({ tenantId: f.tenantId, actor: owner(), memberId });
  });

  it("two presses at once make one member", async () => {
    const p = await person();
    const token = await invite(owner(), p.email, [reader]);
    const answers = await Promise.all([code(accept(token, p)), code(accept(token, p))]);
    expect(answers.sort()).toEqual(["FORBIDDEN", "ok"]);
    expect(await f.platform.member.count({ where: { tenantId: f.tenantId, userId: p.id } })).toBe(1);
    expect(await f.audits("member.joined")).toHaveLength(1);
  });

  it("another link to somebody who is in already changes nothing about them — a suspension above all", async () => {
    const p = await person();
    const token = await invite(owner(), p.email, [reader]);
    const { memberId } = await accept(token, p);
    const standing = await f.platform.memberInvite.findFirstOrThrow({ where: { tenantId: f.tenantId, email: p.email } });
    // A second one still open, as two sent before slice 144 could leave.
    const twin = async () => {
      const own = await person();
      const t = await invite(owner(), own.email, [f.roleId("employee")]);
      await f.platform.memberInvite.updateMany({ where: { tenantId: f.tenantId, email: own.email }, data: { email: p.email } });
      return t;
    };
    expect(standing.status).toBe("ACCEPTED");
    expect(await accept(await twin(), p)).toEqual({ tenantId: f.tenantId, memberId });
    expect(await rolesOf(p.id)).toEqual([reader]);

    const later = await twin();
    await suspendMember({ tenantId: f.tenantId, actor: owner(), memberId });
    expect(await code(accept(later, p))).toBe("FORBIDDEN");
    expect(await f.platform.member.findUniqueOrThrow({ where: { id: memberId } })).toMatchObject({ status: "SUSPENDED" });
    expect(await rolesOf(p.id)).toEqual([reader]);
  });
});

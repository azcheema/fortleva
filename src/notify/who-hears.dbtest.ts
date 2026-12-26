import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withTenant } from "@/db";
import { setupTenant } from "@/members/dbtest-fixture";

import { whoHears } from "./who-hears";

/**
 * SOMEBODY AT THE AGENCY ALWAYS HEARS (slice 142, C117) against the real
 * database and the real `app_runtime` role: the project's lead and with them
 * its people, or the client's when nobody is on it, else the workspace's owners
 * — each step only the people who can open the thing, and a step with nobody
 * left in it handing over to the next.
 *
 * What each announcer does with the answer is its own suite's: a request
 * (`portal-writes`), a comment (`portal-comment`), a tick (`contact-tasks`), a
 * sign-off (`src/portal/signoff`), a budget (`reports`), an update that is due
 * or could not go out (`update-reminders`, `scheduled-updates`).
 *
 * Tenant slug prefix `hears-` is registered in `DBTEST_PREFIXES`
 * (e2e/fixtures/seed-cli.ts) so `sweep-dbtests` collects orphans.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
const extraUsers: string[] = [];

/** A client with somebody on it, and one with nobody who is still here. */
const acme = randomUUID();
const beta = randomUUID();
/** Led by the manager, with the manager and the employee on it. */
const staffed = randomUUID();
/** No lead, nobody on it. */
const empty = randomUUID();
/** A new project: whoever made it leads it, and nobody is on it. */
const fresh = randomUUID();
/** Its lead put themselves on it, and nobody else. */
const alone = randomUUID();
/** Its lead has left, and the one other person on it may not open tasks. */
const deserted = randomUUID();
/** Its lead is still here, but it is out of their reach. */
const outOfReach = randomUUID();
/** Beta's, with nobody on it. */
const betaSite = randomUUID();

/** On Acme, and on none of its projects. */
let ofClient: string;
/** An employee on nothing at all. */
let stray: string;
let secondOwner: string;

const TASK = ["project:view", "work_item:view"] as const;

const heard = (
  on: { clientId: string; projectId: string | null },
  codes: readonly string[] = TASK,
  first?: Parameters<typeof whoHears>[4],
) =>
  withTenant(f.tenantId, { type: "system" }, async (tx) =>
    Object.fromEntries(await whoHears(tx, f.tenantId, on, codes, first)),
  );

beforeAll(async () => {
  f = await setupTenant("hears");
  const db = f.platform;
  const tenantId = f.tenantId;
  const person = async (label: string, roleId: string, status: "ACTIVE" | "SUSPENDED" = "ACTIVE") => {
    const userId = randomUUID();
    await db.user.create({ data: { id: userId, name: label, email: `${label}-hears-${userId.slice(0, 8)}@test.invalid` } });
    extraUsers.push(userId);
    const member = await db.member.create({ data: { tenantId, userId, status }, select: { id: true } });
    await db.memberRole.create({ data: { tenantId, memberId: member.id, roleId } });
    return member.id;
  };

  ofClient = await person("ofclient", f.roleId("employee"));
  stray = await person("stray", f.roleId("employee"));
  secondOwner = await person("secondowner", f.roleId("owner"));
  await person("ownerwholeft", f.roleId("owner"), "SUSPENDED");
  const left = await person("left", f.roleId("employee"), "SUSPENDED");
  // Sees the project and none of its tasks.
  const noTasks = await db.role.create({ data: { tenantId, name: "No tasks" }, select: { id: true } });
  const projectView = await db.permission.findFirstOrThrow({ where: { code: "project:view" }, select: { id: true } });
  await db.rolePermission.create({
    data: { tenantId, roleId: noTasks.id, permissionId: projectView.id, source: "TENANT_GRANT" },
  });
  const blind = await person("blind", noTasks.id);

  await db.client.createMany({
    data: [
      { id: acme, tenantId, name: "Acme" },
      { id: beta, tenantId, name: "Beta" },
    ],
  });
  const manager = f.seats.manager.memberId;
  await db.project.createMany({
    data: [
      { id: staffed, tenantId, clientId: acme, key: "HRA", name: "Staffed", leadMemberId: manager },
      { id: empty, tenantId, clientId: acme, key: "HRB", name: "Empty" },
      { id: fresh, tenantId, clientId: acme, key: "HRF", name: "New", leadMemberId: manager },
      { id: alone, tenantId, clientId: acme, key: "HRG", name: "Alone", leadMemberId: manager },
      { id: deserted, tenantId, clientId: acme, key: "HRC", name: "Deserted", leadMemberId: left },
      { id: outOfReach, tenantId, clientId: acme, key: "HRD", name: "Out of reach", leadMemberId: stray },
      { id: betaSite, tenantId, clientId: beta, key: "HRE", name: "Beta's" },
    ],
  });
  await db.memberProject.createMany({
    data: [
      { tenantId, projectId: staffed, memberId: manager },
      { tenantId, projectId: staffed, memberId: f.seats.employee.memberId },
      { tenantId, projectId: alone, memberId: manager },
      { tenantId, projectId: deserted, memberId: left },
      { tenantId, projectId: deserted, memberId: blind },
    ],
  });
  await db.memberClient.createMany({
    data: [
      { tenantId, clientId: acme, memberId: ofClient },
      { tenantId, clientId: beta, memberId: left },
    ],
  });
}, 120_000);

afterAll(async () => {
  if (!f) return;
  const where = { where: { tenantId: f.tenantId } };
  await f.platform.memberProject.deleteMany(where);
  await f.platform.memberClient.deleteMany(where);
  await f.platform.$executeRaw`DELETE FROM search_index WHERE tenant_id = ${f.tenantId}`;
  await f.platform.project.deleteMany(where);
  await f.platform.client.deleteMany(where);
  await f.cleanup();
  await f.platform.user.deleteMany({ where: { id: { in: extraUsers } } });
}, 120_000);

describe("the nearest people who can open it", () => {
  it("the project's own, the lead as the lead though also assigned — and nobody further out", async () => {
    expect(await heard({ clientId: acme, projectId: staffed })).toEqual({
      [f.seats.manager.memberId]: "PROJECT_LEAD",
      [f.seats.employee.memberId]: "PROJECT_MEMBER",
    });
  });

  it("a project nobody has been put on: the client's people, beside its lead when it has one", async () => {
    expect(await heard({ clientId: acme, projectId: empty })).toEqual({ [ofClient]: "CLIENT_MEMBER" });
    expect(await heard({ clientId: acme, projectId: fresh })).toEqual({
      [f.seats.manager.memberId]: "PROJECT_LEAD",
      [ofClient]: "CLIENT_MEMBER",
    });
  });

  it("a lead who is on the project is its team of one, and hears alone", async () => {
    expect(await heard({ clientId: acme, projectId: alone })).toEqual({ [f.seats.manager.memberId]: "PROJECT_LEAD" });
  });

  it("a project whose people have left, may not open its tasks or cannot reach it: the client's people", async () => {
    expect(await heard({ clientId: acme, projectId: deserted })).toEqual({ [ofClient]: "CLIENT_MEMBER" });
    expect(await heard({ clientId: acme, projectId: outOfReach })).toEqual({ [ofClient]: "CLIENT_MEMBER" });
  });

  it("nobody on the client either, or nobody who is still here: every owner who is", async () => {
    const owners = { [f.seats.owner.memberId]: "OWNER", [secondOwner]: "OWNER" };
    expect(await heard({ clientId: beta, projectId: betaSite })).toEqual(owners);
    expect(await heard({ clientId: beta, projectId: null }, ["client:view"])).toEqual(owners);
  });

  it("an id that is missing finds nobody on the way, never everybody: the owners", async () => {
    const owners = { [f.seats.owner.memberId]: "OWNER", [secondOwner]: "OWNER" };
    const missing = undefined as unknown as string;
    expect(await heard({ clientId: missing, projectId: null }, ["client:view"])).toEqual(owners);
    expect(await heard({ clientId: missing, projectId: staffed })).toEqual(owners);
    expect(await heard({ clientId: acme, projectId: missing })).toEqual({ [ofClient]: "CLIENT_MEMBER" });
  });

  it("with no project it starts at the client — never with somebody who is only on one of its projects", async () => {
    expect(await heard({ clientId: acme, projectId: null }, ["client:view"])).toEqual({ [ofClient]: "CLIENT_MEMBER" });
  });
});

describe("somebody the caller names comes first", () => {
  it("they hear alone, while they can open it", async () => {
    const on = { clientId: acme, projectId: staffed };
    expect(await heard(on, TASK, [["ASSIGNEE", [f.seats.employee.memberId]]])).toEqual({
      [f.seats.employee.memberId]: "ASSIGNEE",
    });
    // …and not once it is out of their reach, nor when nobody is named.
    const people = await heard(on);
    expect(await heard(on, TASK, [["ASSIGNEE", [stray]]])).toEqual(people);
    expect(await heard(on, TASK, [["ASSIGNEE", [null]]])).toEqual(people);
  });

  it("each name is a step of its own, in the order given", async () => {
    const on = { clientId: acme, projectId: staffed };
    const first = (watchers: string[]): Parameters<typeof whoHears>[4] => [
      ["BUDGET_WATCHER", watchers],
      ["PROJECT_LEAD", [f.seats.manager.memberId]],
    ];
    expect(await heard(on, TASK, first([stray]))).toEqual({ [f.seats.manager.memberId]: "PROJECT_LEAD" });
    expect(await heard(on, TASK, first([f.seats.admin.memberId, stray]))).toEqual({
      [f.seats.admin.memberId]: "BUDGET_WATCHER",
    });
  });
});

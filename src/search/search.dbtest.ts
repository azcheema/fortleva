import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PERMISSIONS } from "@/authz/catalog";
import { setupTenant } from "@/members/dbtest-fixture";
import { startContract } from "@/modules/contracts/drafts";
import { createDraft } from "@/modules/invoicing/drafts";
import { createAsset } from "@/modules/vault";
import { createItem } from "@/modules/work";
import { setModuleEnabled } from "@/preferences/service";
import { changeProjectKey } from "@/projects/service";
import { RATE_LIMIT_POLICIES, allowLocal, resetLocalLimiter } from "@/ratelimit";
import { createService } from "@/services/service";

import { CODES_BY_TYPE, search, type SearchHit } from "./query";
import { PER_TYPE_LIMIT, type SearchEntityType } from "./shape";

/**
 * The first reader of `search_index`, against the real database and the
 * real `app_runtime` role.
 *
 * What is at stake is not that search finds things — it is the two
 * properties nothing else in the estate can enforce:
 *
 *   1. MEMBER SCOPE IS HAND-APPLIED HERE. RLS on this table carries
 *      tenant isolation and the contact portal gate and nothing else, so
 *      a bare tenant-scoped read returns every project's rows, and the
 *      index row already holds the title. `scopeWhere` cannot be used
 *      (the table is deliberately not a Prisma model), and AUTHZ.md now
 *      says plainly that only a dbtest guards this — there is no lint
 *      rule, whatever the doc used to claim. This file IS that dbtest.
 *   2. THE CONFIG COMES FROM THE ROW. The one prior query in the repo
 *      hardcodes `fortleva_sv`; copying it would return nothing for an
 *      `en` tenant, silently.
 */

let f: Awaited<ReturnType<typeof setupTenant>>;
/** The employee is scoped to this client only. */
let clientId: string;
let projectId: string;
/** A different client entirely — never in the employee's scope. */
let foreignClientId: string;
let foreignProjectId: string;
/** A word that exists in no dictionary, so a match is never incidental. */
const token = `zqxwv${randomUUID().slice(0, 8).replace(/-/g, "")}`;

beforeAll(async () => {
  f = await setupTenant("search");
  clientId = randomUUID();
  projectId = randomUUID();
  foreignClientId = randomUUID();
  foreignProjectId = randomUUID();
  await f.platform.client.create({ data: { id: clientId, tenantId: f.tenantId, name: "Search Co" } });
  await f.platform.project.create({
    data: { id: projectId, tenantId: f.tenantId, clientId, key: "SRCH", name: "Search project" },
  });
  await f.platform.client.create({
    data: { id: foreignClientId, tenantId: f.tenantId, name: "Not yours" },
  });
  await f.platform.project.create({
    data: {
      id: foreignProjectId,
      tenantId: f.tenantId,
      clientId: foreignClientId,
      key: "SRCHX",
      name: "Foreign project",
    },
  });
  // The employee holds ONE client. The owner holds `client:view_all`.
  await f.platform.memberClient.create({
    data: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, clientId },
  });
}, 60_000);

beforeEach(() => resetLocalLimiter());

afterAll(async () => {
  const db = f.platform;
  // search_index first and by tenant: its rows are trigger-fed with no
  // FK, so deleting the sources below reaches most of them, and nothing
  // reaches a row whose source is already gone.
  await db.$executeRaw`DELETE FROM search_index WHERE tenant_id = ${f.tenantId}`;
  // comment RESTRICTs project (comment_tenant_id_project_id_fkey), so it
  // goes before the work items and the project — the same shape as the
  // tenant_preference gap that once made a teardown fail with a 23001.
  await db.comment.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItemActivity.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId, parentId: { not: null } } });
  await db.workItem.deleteMany({ where: { tenantId: f.tenantId } });
  await db.workflowState.deleteMany({ where: { tenantId: f.tenantId } });
  await db.document.deleteMany({ where: { tenantId: f.tenantId } });
  // Its contracts go with them, under the same maintenance.
  await f.deleteInvoices();
  await db.service.deleteMany({ where: { tenantId: f.tenantId } });
  await db.clientAsset.deleteMany({ where: { tenantId: f.tenantId } });
  await db.memberProject.deleteMany({ where: { tenantId: f.tenantId } });
  await db.memberClient.deleteMany({ where: { tenantId: f.tenantId } });
  await db.project.deleteMany({ where: { tenantId: f.tenantId } });
  await db.client.deleteMany({ where: { tenantId: f.tenantId } });
  await db.tenantCounter.deleteMany({ where: { tenantId: f.tenantId } });
  // What the modules switched off and on again leave behind.
  await db.tenantPreference.deleteMany({ where: { tenantId: f.tenantId } });
  await f.cleanup();
}, 60_000);

const ownerCtx = () => ({ tenantId: f.tenantId, actor: f.seats.owner.actor });
const employeeCtx = () => ({ tenantId: f.tenantId, actor: f.seats.employee.actor });
const adminCtx = () => ({ tenantId: f.tenantId, actor: f.seats.admin.actor });

const hits = async (ctx: ReturnType<typeof ownerCtx>, q: string) => {
  const r = await search(ctx, q);
  return r.kind === "results" ? r.hits : [];
};
const titles = async (ctx: ReturnType<typeof ownerCtx>, q: string) =>
  (await hits(ctx, q)).map((h) => h.title).sort();

/** The employee's role holds one code less, while `run` does. */
async function without(code: string, run: () => Promise<void>): Promise<void> {
  const role = await f.platform.role.findFirstOrThrow({ where: { tenantId: f.tenantId, templateKey: "employee" } });
  const { id: permissionId } = await f.platform.permission.findFirstOrThrow({ where: { code } });
  // Permission changes are cached per tenant by permissionsVersion.
  const heard = () => f.platform.tenant.update({ where: { id: f.tenantId }, data: { permissionsVersion: { increment: 1 } } });
  const taken = await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: role.id, permissionId } });
  expect(taken.count, code).toBe(1);
  await heard();
  try {
    await run();
  } finally {
    await f.platform.rolePermission.create({ data: { tenantId: f.tenantId, roleId: role.id, permissionId } });
    await heard();
  }
}

describe("search — the scope boundary", () => {
  it("A MEMBER NEVER SEES A ROW FROM A CLIENT THEY ARE NOT ON — the only thing enforcing it is this query", async () => {
    const mine = `Mine ${token}`;
    const theirs = `Theirs ${token}`;
    await createItem(ownerCtx(), { projectId, title: mine });
    await createItem(ownerCtx(), { projectId: foreignProjectId, title: theirs });

    // The owner holds client:view_all, so both.
    expect(await titles(ownerCtx(), token)).toEqual([mine, theirs].sort());
    // The employee holds one client, so one — and NOT the other's title,
    // which the index row carries in full.
    expect(await titles(employeeCtx(), token)).toEqual([mine]);
  });

  it("A SEAT WITH NO ASSIGNMENTS SEES NOTHING — deny-default, without a query reaching the table", async () => {
    // The admin template holds `client:view_all` in this product (the
    // CMA row), so the genuinely scope-limited seat is the employee.
    // This one is the employee with its assignment removed.
    await f.platform.memberClient.deleteMany({
      where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId },
    });
    try {
      expect(await titles(employeeCtx(), token)).toEqual([]);
    } finally {
      await f.platform.memberClient.create({
        data: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, clientId },
      });
    }
  });

  it("admin holds client:view_all, so it is NOT scope-limited — the trap a previous slice paid for", async () => {
    // AGENTS.md records this: an unassigned seat is not automatically an
    // out-of-scope one. Asserting it here stops a future reader
    // concluding from the test above that any seat without a
    // MemberClient row is blind.
    expect((await titles(adminCtx(), token)).length).toBeGreaterThan(0);
  });
});

describe("search — the permission gate", () => {
  it("SCOPE IS NOT A PERMISSION: an assignment without a read permission returns NOTHING", async () => {
    // The escalation this gate exists to stop. Assignments and roles are
    // independent axes (AUTHZ.md §4, "Permission ∧ scope"), so a member
    // can hold a MemberClient row and a role that grants no read at all.
    // Unguarded, search would still have handed them every task title,
    // every document name, every client and contact name — and the first
    // 140 characters of every internal COMMENT, because a COMMENT row's
    // title IS left(body_text, 140).
    const title = `Gated ${token}`;
    await createItem(ownerCtx(), { projectId, title });
    // Sanity: the employee CAN see it while holding the employee role.
    expect(await titles(employeeCtx(), token)).toContain(title);

    const seats = await f.platform.memberRole.findMany({
      where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId },
    });
    await f.platform.memberRole.deleteMany({
      where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId },
    });
    try {
      // Same member, same MemberClient assignment, no role.
      expect(await titles(employeeCtx(), token)).toEqual([]);
    } finally {
      await f.platform.memberRole.createMany({
        data: seats.map((r) => ({ tenantId: r.tenantId, memberId: r.memberId, roleId: r.roleId })),
        skipDuplicates: true,
      });
    }
  });

  it("a type whose permission is missing drops out, and the rest still answer", async () => {
    // Losing one read must narrow the answer, not empty it. The employee
    // keeps every permission except work_item:view, so the CLIENT row
    // still matches by name while the task does not.
    const named = `Uniquename${token}`;
    await f.platform.client.update({ where: { id: clientId }, data: { name: named } });
    await createItem(ownerCtx(), { projectId, title: `Task ${named}` });
    try {
      await without("work_item:view", async () => {
        const found = await hits(employeeCtx(), named);
        expect(found.some((h) => h.entityType === "WORK_ITEM")).toBe(false);
        expect(found.some((h) => h.entityType === "CLIENT")).toBe(true);
      });
    } finally {
      await f.platform.client.update({ where: { id: clientId }, data: { name: "Search Co" } });
    }
  });

  it("A TASK OPENS IN ITS PROJECT: without `project:view` neither it nor what is said on it is found", async () => {
    const word = `Projektlos${token}`;
    await f.platform.client.update({ where: { id: clientId }, data: { name: `${word} AB` } });
    const item = await createItem(ownerCtx(), { projectId, title: `Task ${word}` });
    await f.platform.comment.create({
      data: {
        tenantId: f.tenantId,
        subjectType: "WORK_ITEM",
        subjectId: item.id,
        clientId,
        projectId,
        authorMemberId: f.seats.owner.memberId,
        body: {},
        bodyText: `${word} sagt om den`,
      },
    });
    const kinds = async () => (await hits(employeeCtx(), word)).map((h) => h.entityType);
    try {
      expect(await kinds()).toEqual(["CLIENT", "WORK_ITEM", "COMMENT"]);
      await without("project:view", async () => expect(await kinds()).toEqual(["CLIENT"]));
      expect(await kinds()).toEqual(["CLIENT", "WORK_ITEM", "COMMENT"]);
    } finally {
      await f.platform.client.update({ where: { id: clientId }, data: { name: "Search Co" } });
    }
  });

  it("A FILE NAMES ITS CLIENT OR ITS PROJECT to whoever may open those, and is a file on the Files page to the others", async () => {
    const word = `Ritning${token}`;
    const file = (name: string, place: { clientId?: string; projectId?: string }) =>
      f.platform.document.create({ data: { tenantId: f.tenantId, name: `${word} ${name}`, kind: "GENERAL", ...place } });
    await file("a", { clientId, projectId });
    await file("b", { clientId });
    await file("c", {});
    const places = async () => (await hits(employeeCtx(), word)).map((h) => [h.title.slice(-1), h.subtitle, h.href]).sort();
    const ofProject = ["a", "SRCH", "/projects/SRCH/files"];
    const ofClient = ["b", "Search Co", `/clients/${clientId}/files`];
    const unplaced = (name: string) => [name, null, "/files"];
    expect(await places()).toEqual([ofProject, ofClient, unplaced("c")]);
    await without("project:view", async () => expect(await places()).toEqual([unplaced("a"), ofClient, unplaced("c")]));
    await without("client:view", async () => expect(await places()).toEqual([ofProject, unplaced("b"), unplaced("c")]));
  });

  it("A MODULE THE TENANT SWITCHED OFF DROPS ITS TYPES, and the rest still answer", async () => {
    // Each type's gate is the whole of `requireAccess` — flag, plan,
    // tenant preference, permission — not the permission alone. The owner
    // holds every code, so only the module gate can take tasks away here,
    // while clients (core, never switched off) keep answering. It is also
    // the gate a lost race would have opened: `preferenceEnabled` reads a
    // missing answer as "on", which is why `allowedTypes` asks one code at
    // a time (`src/authz/authz-batches.test.ts`).
    const named = `Modoff${token}`;
    await f.platform.client.update({ where: { id: clientId }, data: { name: named } });
    await createItem(ownerCtx(), { projectId, title: `Task ${named}` });
    const before = await hits(ownerCtx(), named);
    expect(before.some((h) => h.entityType === "WORK_ITEM")).toBe(true);
    expect(before.some((h) => h.entityType === "CLIENT")).toBe(true);

    await f.platform.tenantPreference.create({
      data: { tenantId: f.tenantId, key: "module.work.enabled", value: false },
    });
    try {
      const found = await hits(ownerCtx(), named);
      expect(found.some((h) => h.entityType === "WORK_ITEM")).toBe(false);
      expect(found.some((h) => h.entityType === "CLIENT")).toBe(true);
    } finally {
      await f.platform.tenantPreference.deleteMany({
        where: { tenantId: f.tenantId, key: "module.work.enabled" },
      });
      await f.platform.client.update({ where: { id: clientId }, data: { name: "Search Co" } });
    }
  });

  it("every type is read under a real view code — a typo would drop that type for everyone, silently", () => {
    // `requireAccess` refuses an unknown code without a word, so a
    // misspelt entry here would not fail loudly anywhere: the type would
    // simply never be searchable again.
    const known = new Set(PERMISSIONS.map((p) => p.code));
    for (const [type, codes] of Object.entries(CODES_BY_TYPE)) {
      expect(codes.length, type).toBeGreaterThan(0);
      for (const code of codes) {
        expect(known.has(code), `${type} → ${code}`).toBe(true);
        expect(code.endsWith(":view"), `${type} → ${code}`).toBe(true);
      }
    }
  });
});

describe("search — the hydrate belt", () => {
  it("A SOFT-DELETED TASK STOPS BEING FINDABLE even if its index row lingers", async () => {
    // §6.19's second belt. The feed removes the row on a soft delete, so
    // this simulates the failure the belt exists for: an index row that
    // outlives its source, which is exactly what search_feed_document
    // did until 2026-09-06, and what a COMMENT on a deleted task did
    // until the cascade of 2026-09-07. Rows that predate either fix, and
    // hand-run maintenance paths, are what the belt still covers.
    const title = `Stale ${token}`;
    const item = await createItem(ownerCtx(), { projectId, title });
    expect(await titles(ownerCtx(), token)).toContain(title);

    // Soft-delete it — the feed removes the index row — then put the row
    // BACK. That is the state a missed feed leaves behind, and it is the
    // only way to produce it here: DISABLE TRIGGER needs table
    // ownership, which app_platform does not have.
    await f.platform.workItem.update({ where: { id: item.id }, data: { deletedAt: new Date() } });
    await f.platform.$executeRawUnsafe(
      `INSERT INTO search_index
         (id, tenant_id, entity_type, entity_id, client_id, project_id, title, lang)
       VALUES ($1, $2, 'WORK_ITEM', $3, $4, $5, $6, search_lang($2))
       ON CONFLICT (tenant_id, entity_type, entity_id) DO NOTHING`,
      randomUUID(),
      f.tenantId,
      item.id,
      clientId,
      projectId,
      title,
    );

    // The index row is still there…
    const stillIndexed = await f.platform.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM search_index
       WHERE tenant_id = ${f.tenantId} AND entity_type = 'WORK_ITEM' AND entity_id = ${item.id}`;
    expect(stillIndexed[0]?.n).toBe(1);
    // …and search does not return it.
    expect(await titles(ownerCtx(), token)).not.toContain(title);
  });
});

describe("search — the query itself", () => {
  it("finds a task by a word in its title, and reports the type and the ids", async () => {
    const title = `Fönsterputsning ${token}`;
    const created = await createItem(ownerCtx(), { projectId, title });
    const found = (await hits(ownerCtx(), token)).find((h) => h.entityId === created.id);
    expect(found).toBeDefined();
    expect(found!.entityType).toBe("WORK_ITEM");
    expect(found!.subtitle).toMatch(/^SRCH-\d+$/);
  });

  it("matches through the tenant's own config — an accent is not a different word", async () => {
    // `fortleva_sv`/`fortleva_en` both run unaccent, so the ASCII
    // spelling must find the accented title. This is the assertion that
    // fails if a future reader hardcodes a config or drops unaccent.
    const title = `Åtgärdslista ${token}`;
    await createItem(ownerCtx(), { projectId, title });
    expect(await titles(ownerCtx(), `Atgardslista ${token}`)).toContain(title);
  });

  it("a query of nothing but stop words is EMPTY-QUERY, not 'no results'", async () => {
    // The two are different answers to the member: one says the query
    // said nothing, the other says the workspace holds nothing.
    const r = await search(ownerCtx(), "och");
    expect(r.kind).toBe("empty-query");
    const blank = await search(ownerCtx(), "   ");
    expect(blank.kind).toBe("empty-query");
  });

  it("a query that matches nothing is RESULTS with none — the honest empty", async () => {
    const r = await search(ownerCtx(), `absolutelynothingmatchesthis${token}`);
    expect(r.kind).toBe("results");
    expect(r.kind === "results" && r.hits).toEqual([]);
  });

  it("caps each type, so one noisy type cannot crowd out the rest", async () => {
    const crowd = `crowd${token}`;
    for (let i = 0; i < PER_TYPE_LIMIT + 4; i++) {
      await createItem(ownerCtx(), { projectId, title: `${crowd} ${i}` });
    }
    const found = await hits(ownerCtx(), crowd);
    expect(found.length).toBe(PER_TYPE_LIMIT);
    expect(found.every((h) => h.entityType === "WORK_ITEM")).toBe(true);

    // It SAYS that there is more of them, and one kind alone shows them all: five of
    // nine tasks looked like all there was.
    const every = await search(ownerCtx(), crowd);
    expect(every.kind === "results" && every.more).toEqual(["WORK_ITEM"]);
    const tasks = await search(ownerCtx(), crowd, { only: "WORK_ITEM" });
    expect(tasks.kind === "results" && [tasks.hits.length, tasks.more]).toEqual([PER_TYPE_LIMIT + 4, []]);
    const clients = await search(ownerCtx(), crowd, { only: "CLIENT" });
    expect(clients.kind === "results" && [clients.hits, clients.more]).toEqual([[], []]);
  });

  it("every hit carries an address built from the LIVE source, not parsed out of a label", async () => {
    // The index has neither the project key nor the item number as a
    // field — only baked into `subtitle` as "SRCH-12". Parsing an
    // address back out of a label is how a project rename silently
    // breaks every link, so the hydrate that re-reads the source for
    // freshness returns the address too.
    const title = `Addressable ${token}`;
    const item = await createItem(ownerCtx(), { projectId, title });
    const hit = (await hits(ownerCtx(), token)).find((h) => h.entityId === item.id);
    expect(hit?.href).toBe(`/projects/SRCH/backlog?item=SRCH-${item.number}`);

    // A CLIENT row addresses its card; a PROJECT row its overview.
    const named = `Addressableclient${token}`;
    await f.platform.client.update({ where: { id: clientId }, data: { name: named } });
    try {
      const client = (await hits(ownerCtx(), named)).find((h) => h.entityType === "CLIENT");
      expect(client?.href).toBe(`/clients/${clientId}`);
    } finally {
      await f.platform.client.update({ where: { id: clientId }, data: { name: "Search Co" } });
    }
  });

  it("A COMMENT IS FINDABLE ON ITS OWN, even when its task's title matches nothing", async () => {
    // The defect this pins: the hydrate built its work-item lookup from
    // the work-item HITS only, so a comment whose parent task did not
    // also match the same query resolved to no address and was dropped
    // — silently making comments unsearchable while the page, the
    // palette and both message catalogues all promised them.
    const word = `kommentarord${token}`;
    const item = await createItem(ownerCtx(), { projectId, title: "Ett helt annat namn" });
    await f.platform.comment.create({
      data: {
        tenantId: f.tenantId,
        subjectType: "WORK_ITEM",
        subjectId: item.id,
        clientId,
        projectId,
        authorMemberId: f.seats.owner.memberId,
        body: {},
        bodyText: `${word} står i kommentaren`,
      },
    });

    const found = (await hits(ownerCtx(), word)).find((h) => h.entityType === "COMMENT");
    expect(found).toBeDefined();
    // And it addresses the task it was written on.
    expect(found!.href).toBe(`/projects/SRCH/backlog?item=SRCH-${item.number}`);

    // It is text and not a name: by whole words alone, and below whatever is called so.
    expect((await hits(ownerCtx(), word.slice(0, -2))).filter((h) => h.entityType === "COMMENT")).toEqual([]);
    const named = await createItem(ownerCtx(), { projectId, title: `Om ${word}` });
    const both = await hits(ownerCtx(), word);
    expect(both.map((h) => h.entityType)).toEqual(["WORK_ITEM", "COMMENT"]);
    expect(both[0]!.entityId).toBe(named.id);
  });

  it("AN ARCHIVED TASK'S ADDRESS ASKS FOR ARCHIVED ROWS — or the link opens a backlog that hides it", async () => {
    // Archived rows stay in the index by design (the work_item feed says
    // so), but the backlog resolves `?item=` against a list that drops
    // them unless asked. Without the flag the row opens a page with no
    // peek and no explanation.
    const title = `Arkiverad ${token}`;
    const item = await createItem(ownerCtx(), { projectId, title });
    await f.platform.workItem.update({
      where: { id: item.id },
      data: { archivedAt: new Date() },
    });
    const hit = (await hits(ownerCtx(), token)).find((h) => h.entityId === item.id);
    expect(hit?.href).toBe(`/projects/SRCH/backlog?item=SRCH-${item.number}&archived=1`);
  });

  it("A RENAMED PROJECT KEY still addresses correctly — the index may keep the dead key, the hit does not", async () => {
    // The index row's subtitle is written at feed time, so after a key change
    // that no service made it reads "SRCH-12" until the task is next touched.
    // The href and the line under the title must follow the live project,
    // which is the whole reason neither is read out of the subtitle.
    const title = `Renamed ${token}`;
    const item = await createItem(ownerCtx(), { projectId, title });
    await f.platform.project.update({ where: { id: projectId }, data: { key: "SRCH2" } });
    try {
      const hit = (await hits(ownerCtx(), token)).find((h) => h.entityId === item.id);
      expect(hit?.subtitle).toBe(`SRCH2-${item.number}`);
      expect(hit?.href).toBe(`/projects/SRCH2/backlog?item=SRCH2-${item.number}`); // the live address
    } finally {
      await f.platform.project.update({ where: { id: projectId }, data: { key: "SRCH" } });
    }
  });

  it("after a project got a new key its tasks are found by it, and by the old one no more", async () => {
    const item = await createItem(ownerCtx(), { projectId, title: `Nyckel ${token}` });
    const finds = async (q: string) => (await hits(ownerCtx(), q)).some((h) => h.entityId === item.id);
    expect(await finds(`SRCH-${item.number}`)).toBe(true);
    await changeProjectKey(ownerCtx(), projectId, "OMDOPT");
    try {
      expect(await finds(`OMDOPT-${item.number}`)).toBe(true);
      expect(await finds(`SRCH-${item.number}`)).toBe(false);
      expect((await hits(ownerCtx(), `nyckel ${token}`)).find((h) => h.entityId === item.id)).toMatchObject({
        subtitle: `OMDOPT-${item.number}`,
        href: `/projects/OMDOPT/backlog?item=OMDOPT-${item.number}`,
      });
    } finally {
      await changeProjectKey(ownerCtx(), projectId, "SRCH");
    }
    expect(await finds(`SRCH-${item.number}`)).toBe(true);
  });

  it("SELECT never names the tsvector or the regconfig — both raise in the driver", async () => {
    // Not a style point: `tsvector` (OID 3614) and `regconfig` (3734)
    // have no mapping in the pg driver adapter and throw
    // UnsupportedNativeDataType, so `SELECT *` on this table is a
    // runtime error. A green search proves the projection avoids them —
    // this asserts the failure mode exists, so the rule keeps its
    // reason.
    // Matched, not bare: a bare rejects.toThrow() would pass on a typo,
    // a dropped table or a permission error — none of which is the
    // failure this rule exists for.
    await expect(
      f.platform.$queryRawUnsafe(`SELECT * FROM search_index WHERE tenant_id = $1 LIMIT 1`, f.tenantId),
    ).rejects.toThrow(/[Uu]nsupported|tsvector|column type/);
  });
});

/** The kinds and names found, in the answer's own order. */
const named = (found: readonly SearchHit[]) => found.map((h) => [h.entityType, h.title]);

describe("search — part of a word (slice 154)", () => {
  it("finds a name by its beginning, by its middle, and through its accents", async () => {
    const title = `Fönster${token}putsning`;
    const item = await createItem(ownerCtx(), { projectId, title });
    for (const q of [`Fönster${token.slice(0, 4)}`, `fonster${token}`, `${token}puts`, `${token.slice(3)}putsn`, `putsning fonster${token}`]) {
      expect((await hits(ownerCtx(), q)).map((h) => h.entityId), q).toContain(item.id);
    }
  });

  it("takes a word of two letters only where a word begins", async () => {
    await createItem(ownerCtx(), { projectId, title: `Xq ${token}` });
    await createItem(ownerCtx(), { projectId, title: `Maxq ${token}` });
    const found = await titles(ownerCtx(), `xq ${token}`);
    expect(found).toContain(`Xq ${token}`);
    expect(found).not.toContain(`Maxq ${token}`);
  });

  it("puts what is called so above what only holds the word, and what begins with it first", async () => {
    const word = `rang${token}`;
    await f.platform.client.update({ where: { id: clientId }, data: { name: `Rang${token} AB` } });
    const inside = await createItem(ownerCtx(), { projectId, title: `Huvud${word}` });
    const about = await createItem(ownerCtx(), { projectId, title: `Om ${word}` });
    const holds = await createItem(ownerCtx(), { projectId, title: `Texten ${token}` });
    await f.platform.workItem.update({ where: { id: holds.id }, data: { descriptionText: `Här står ${word} i texten` } });
    const first = await createItem(ownerCtx(), { projectId, title: `Rang${token} först` });
    try {
      expect(named(await hits(ownerCtx(), word))).toEqual([
        // The client and the task whose names begin with it, the client first: a tie.
        ["CLIENT", `Rang${token} AB`],
        ["WORK_ITEM", `Rang${token} först`],
        ["WORK_ITEM", `Om ${word}`],
        ["WORK_ITEM", `Huvud${word}`],
        ["WORK_ITEM", `Texten ${token}`],
      ]);
    } finally {
      await f.platform.workItem.updateMany({ where: { id: { in: [inside.id, about.id, holds.id, first.id] } }, data: { deletedAt: new Date() } });
      await f.platform.client.update({ where: { id: clientId }, data: { name: "Search Co" } });
    }
  });

  it("leaves a quote and a minus their meaning", async () => {
    await createItem(ownerCtx(), { projectId, title: `Logga ${token} blå` });
    await createItem(ownerCtx(), { projectId, title: `Logga ${token} röd` });
    expect(await titles(ownerCtx(), `"logga ${token}" -röd`)).toEqual([`Logga ${token} blå`]);
  });

  it("finds the longer words that begin with a very common one", async () => {
    // "och" alone says nothing (above); with something called "Ochra…" it does.
    const item = await createItem(ownerCtx(), { projectId, title: `Ochra${token}` });
    try {
      const found = await search(ownerCtx(), "och");
      expect(found.kind === "results" && found.hits.map((h) => h.entityId)).toEqual([item.id]);
    } finally {
      await f.platform.workItem.update({ where: { id: item.id }, data: { deletedAt: new Date() } });
    }
  });

  it("takes an underscore, a dash by itself, `www` and an `och` for what they are: nobody's word", async () => {
    const finds = async (q: string) => (await hits(ownerCtx(), q)).map((h) => h.title);
    // A file's name has its words between underscores.
    await createItem(ownerCtx(), { projectId, title: `Logga_v2_${token}.png` });
    for (const q of [`v2 ${token}`, `logga v2 ${token}`, `logga_v2_${token}`, `${token}.png`]) {
      expect(await finds(q), q).toEqual([`Logga_v2_${token}.png`]);
    }
    // A dash between two names, which the database would read as "without the next word".
    await createItem(ownerCtx(), { projectId, title: `Pilen${token} webb` });
    await createItem(ownerCtx(), { projectId, title: `Pilen${token} tryck` });
    expect(await finds(`pilen${token} - webb`)).toEqual([`Pilen${token} webb`]);
    // What a name writes as a sign.
    await createItem(ownerCtx(), { projectId, title: `Drift${token} & underhåll` });
    expect(await finds(`drift${token} och underh`)).toEqual([`Drift${token} & underhåll`]);
    // An address as it is copied, for a domain that is written without the beginning.
    await createAsset(ownerCtx(), { clientId, type: "DOMAIN", name: `Kundens adress ${token}`, identifier: `kund${token}.example.test` });
    expect(await finds(`https://www.kund${token}.example.test`)).toEqual([`Kundens adress ${token}`]);
  });

  it('two letters that are "or" without their accents are the beginning of a word, not the sign', async () => {
    const item = await createItem(ownerCtx(), { projectId, title: `Örebro${token}` });
    try {
      expect(await titles(ownerCtx(), "Ör")).toEqual([`Örebro${token}`]);
      expect(await titles(ownerCtx(), `ör ${token}`)).toEqual([`Örebro${token}`]);
    } finally {
      await f.platform.workItem.update({ where: { id: item.id }, data: { deletedAt: new Date() } });
    }
  });

  it("no typed sign is a pattern's, and a very long one is an answer all the same", async () => {
    const all = await search(ownerCtx(), ".*");
    expect(all.kind === "results" ? all.hits : []).toEqual([]);
    for (const q of ["(((((", "[a-z]+$", "\\m\\M", "a|b|c", "%_%", `${"(a+)+".repeat(40)}$`]) {
      await expect(search(ownerCtx(), q), q).resolves.toBeDefined();
    }
  });
});

describe("search — invoices, contracts, agreements and domains, read as they stand (slice 154)", () => {
  /** What the search finds of a kind, by its id. */
  const of = async (ctx: ReturnType<typeof ownerCtx>, q: string, type: SearchEntityType) =>
    (await hits(ctx, q)).filter((h) => h.entityType === type).map((h) => h.entityId).sort();
  const word = `papper${token}`;
  let theirs: Record<"INVOICE" | "CONTRACT" | "AGREEMENT" | "ASSET", { mine: string; foreign: string }>;
  let onProject: { agreement: string; asset: string };

  beforeAll(async () => {
    const both = async (make: (client: string) => Promise<string>) => ({ mine: await make(clientId), foreign: await make(foreignClientId) });
    theirs = {
      INVOICE: await both((client) => createDraft(ownerCtx(), { clientId: client })),
      CONTRACT: await both(async (client) => (await startContract(ownerCtx(), { clientId: client, templateId: null, title: `Webbavtal ${word}`, signerContactId: null })).id),
      AGREEMENT: await both(async (client) => (await createService(ownerCtx(), { clientId: client, name: `Drift ${word}`, kind: "ONE_TIME" })).id),
      ASSET: await both(async (client) => (await createAsset(ownerCtx(), { clientId: client, type: "DOMAIN", name: `Domän ${word}`, identifier: `www${token}.example.test` })).id),
    };
    onProject = {
      agreement: (await createService(ownerCtx(), { clientId, projectId, name: `Projektdrift ${word}`, kind: "ONE_TIME" })).id,
      asset: (await createAsset(ownerCtx(), { clientId, projectId, type: "DOMAIN", name: `Projektdomän ${word}` })).id,
    };
  }, 60_000);

  it("each is found by part of its name, under its client, and opens where it lives", async () => {
    const found = await hits(ownerCtx(), word.slice(0, -2));
    const one = (type: SearchEntityType, id: string) => found.find((h) => h.entityType === type && h.entityId === id);
    expect(one("CONTRACT", theirs.CONTRACT.mine)).toMatchObject({ title: `Webbavtal ${word}`, subtitle: "Search Co", href: `/contracts/${theirs.CONTRACT.mine}` });
    expect(one("AGREEMENT", theirs.AGREEMENT.mine)).toMatchObject({ subtitle: "Search Co", href: `/clients/${clientId}/agreements#agreement-${theirs.AGREEMENT.mine}` });
    expect(one("ASSET", theirs.ASSET.mine)).toMatchObject({ subtitle: "Search Co", href: `/clients/${clientId}/assets#asset-${theirs.ASSET.mine}` });
    // A domain by its address, whole or in part.
    expect(await of(ownerCtx(), `www${token}.example`, "ASSET")).toEqual([theirs.ASSET.mine, theirs.ASSET.foreign].sort());
    // A draft has no number and no name: it is found by its client and by what it is.
    const draft = (await hits(ownerCtx(), "faktura Search Co")).find((h) => h.entityType === "INVOICE");
    expect(draft).toMatchObject({ entityId: theirs.INVOICE.mine, form: "draft", title: "", subtitle: "Search Co", href: `/invoices/${theirs.INVOICE.mine}` });
    // And each by its client's name.
    const byClient = await hits(ownerCtx(), "Search Co");
    for (const type of ["CLIENT", "INVOICE", "CONTRACT", "AGREEMENT", "ASSET"] as const) {
      expect(byClient.some((h) => h.entityType === type), type).toBe(true);
    }
    expect(byClient[0]).toMatchObject({ entityType: "CLIENT", entityId: clientId });
  });

  it("A MEMBER FINDS ONLY THEIR CLIENTS', AND ONLY WHAT THEIR ROLE OPENS", async () => {
    // The employee is on the one client: its agreements and domains, never the other's;
    // contracts and invoices are not theirs to open at all.
    expect(await of(employeeCtx(), word, "AGREEMENT")).toEqual([theirs.AGREEMENT.mine, onProject.agreement].sort());
    expect(await of(employeeCtx(), word, "ASSET")).toEqual([theirs.ASSET.mine, onProject.asset].sort());
    expect(await of(employeeCtx(), word, "CONTRACT")).toEqual([]);
    expect(await of(employeeCtx(), "faktura", "INVOICE")).toEqual([]);

    // With the two codes they are, of the one client.
    const role = await f.platform.role.findFirstOrThrow({ where: { tenantId: f.tenantId, templateKey: "employee" } });
    const given = await f.platform.permission.findMany({ where: { code: { in: ["invoice:view", "contract:view"] } } });
    const grant = async (on: boolean) => {
      if (on) await f.platform.rolePermission.createMany({ data: given.map((p) => ({ tenantId: f.tenantId, roleId: role.id, permissionId: p.id })) });
      else await f.platform.rolePermission.deleteMany({ where: { tenantId: f.tenantId, roleId: role.id, permissionId: { in: given.map((p) => p.id) } } });
      await f.platform.tenant.update({ where: { id: f.tenantId }, data: { permissionsVersion: { increment: 1 } } });
    };
    await grant(true);
    try {
      expect(await of(employeeCtx(), word, "CONTRACT")).toEqual([theirs.CONTRACT.mine]);
      expect(await of(employeeCtx(), "faktura", "INVOICE")).toEqual([theirs.INVOICE.mine]);

      // On ONE PROJECT of the client, and no longer on the client: the project's domain,
      // never the client's own, nor its papers. Nor the project's agreement: it stands on
      // the client's Agreements tab, which is not theirs.
      await f.platform.memberClient.deleteMany({ where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId } });
      await f.platform.memberProject.create({ data: { tenantId: f.tenantId, memberId: f.seats.employee.memberId, projectId } });
      expect(await of(employeeCtx(), word, "AGREEMENT")).toEqual([]);
      expect(await of(employeeCtx(), word, "ASSET")).toEqual([onProject.asset]);
      expect(await of(employeeCtx(), word, "CONTRACT")).toEqual([]);
      expect(await of(employeeCtx(), "faktura", "INVOICE")).toEqual([]);
    } finally {
      await f.platform.memberProject.deleteMany({ where: { tenantId: f.tenantId, memberId: f.seats.employee.memberId } });
      await f.platform.memberClient.createMany({
        data: [{ tenantId: f.tenantId, memberId: f.seats.employee.memberId, clientId }],
        skipDuplicates: true,
      });
      await grant(false);
    }
  });

  it("each goes with the module that opens it", async () => {
    for (const [module, type] of [["vault", "ASSET"], ["contracts", "CONTRACT"]] as const) {
      expect((await of(ownerCtx(), word, type)).length, type).toBeGreaterThan(0);
      await setModuleEnabled(ownerCtx(), module, false);
      try {
        expect(await of(ownerCtx(), word, type), type).toEqual([]);
        expect((await of(ownerCtx(), word, "AGREEMENT")).length).toBeGreaterThan(0);
      } finally {
        await setModuleEnabled(ownerCtx(), module, true);
      }
    }
  });
});

describe("search — how often (slice 154)", () => {
  it("answers so many a minute to each member, and then says that it did not look", async () => {
    for (let i = 0; i < RATE_LIMIT_POLICIES["search.query"].limit; i++) {
      expect(allowLocal("search.query", `${f.tenantId}:${f.seats.owner.memberId}`)).toBe(true);
    }
    expect((await search(ownerCtx(), token)).kind).toBe("too-many");
    // Nothing typed is no search, and a colleague's are their own.
    expect((await search(ownerCtx(), " ")).kind).toBe("empty-query");
    expect((await search(employeeCtx(), token)).kind).toBe("results");
  });
});

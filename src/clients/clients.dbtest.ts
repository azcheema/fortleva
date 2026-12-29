import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/* eslint-disable no-restricted-imports -- dbtest setup/cleanup uses the raw layer */
import { getPlatformClient } from "@/db/client";
import { actorFor, setupTenant } from "@/members/dbtest-fixture";
import { createProject, listProjectClients } from "@/projects/service";

import { assignMemberToClient } from "./assignments";
import { inviteContact, setContactPortalAccess } from "./contact-access";
import {
  archiveClient,
  clientNeeded,
  createClient,
  createContact,
  deleteContact,
  getClient,
  listClients,
  unarchiveClient,
  updateClient,
  updateClientNotes,
  updateContact,
  type ClientCtx,
} from "./service";

/**
 * Clients + Contact records service against the real DB as app_runtime
 * (PLAN.md Phase 2 non-negotiable tests): deny-default scoping through
 * the service layer (employee assigned to A and B never sees C), the
 * INTERNAL-only notes path (client:edit + direct scope, audited without
 * a value), contact records (no invites), archive/restore.
 */

let t: Awaited<ReturnType<typeof setupTenant>>;
let tenantId: string;
let owner: ClientCtx;
let manager: ClientCtx;
let employee: ClientCtx;
/** People made beside the fixture's four seats: their accounts are not the fixture's to remove. */
const extraUsers: string[] = [];
const ids: Record<"a" | "b" | "c", string> = { a: "", b: "", c: "" };

const notFound = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ reason: "NOT_FOUND" });
const forbidden = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ reason: "FORBIDDEN" });
const domain = (p: Promise<unknown>, code: string) =>
  expect(p).rejects.toMatchObject({ name: "DomainError", code });

beforeAll(async () => {
  t = await setupTenant("clients");
  tenantId = t.tenantId;
  owner = { tenantId, actor: t.seats.owner.actor };
  manager = { tenantId, actor: t.seats.manager.actor };
  employee = { tenantId, actor: t.seats.employee.actor };
});

afterAll(async () => {
  // beforeAll threw before tenantId was assigned (e.g. an unseeded
  // catalog): there is nothing tenant-scoped to clean, and running the
  // deletes would hand Prisma undefined filters it silently DROPS —
  // the 2026-08-31 dev-DB wipe. The platform client's undefined-where
  // guard is the belt; this is the per-hook belt.
  if (tenantId === undefined) return;
  const db = getPlatformClient();
  await db.contact.deleteMany({ where: { tenantId } });
  await db.memberProject.deleteMany({ where: { tenantId } });
  await db.project.deleteMany({ where: { tenantId } });
  await db.memberClient.deleteMany({ where: { tenantId } });
  await db.client.deleteMany({ where: { tenantId } });
  await db.memberRole.deleteMany({ where: { tenantId, member: { userId: { in: extraUsers } } } });
  await db.member.deleteMany({ where: { tenantId, userId: { in: extraUsers } } });
  await db.user.deleteMany({ where: { id: { in: extraUsers } } });
  await t.cleanup();
});

describe("what helps a member who has no client to choose (slice 150)", () => {
  /** One client of their own, `codes` through a role made for them, and no more. */
  const customMember = async (label: string, codes: readonly string[], clientId: string): Promise<ClientCtx> => {
    const db = getPlatformClient();
    const email = `${label}-${randomUUID().slice(0, 8)}@test.invalid`;
    const userId = randomUUID();
    extraUsers.push(userId);
    await db.user.create({ data: { id: userId, name: email, email } });
    const member = await db.member.create({ data: { tenantId, userId } });
    const role = await db.role.create({ data: { tenantId, name: `Needed ${label}` } });
    const perms = await db.permission.findMany({ where: { code: { in: [...codes] } } });
    expect(perms).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: perms.map((p) => ({ tenantId, roleId: role.id, permissionId: p.id })) });
    await db.memberRole.create({ data: { tenantId, memberId: member.id, roleId: role.id } });
    await db.memberClient.create({ data: { tenantId, memberId: member.id, clientId } });
    return { tenantId, actor: actorFor(member.id) };
  };

  it("nobody has made one yet: whoever may add one adds it, the others ask", async () => {
    expect(await clientNeeded(owner)).toEqual({ step: "add", restorable: false });
    expect(await clientNeeded(manager)).toEqual({ step: "add", restorable: false });
    expect(await clientNeeded(employee)).toEqual({ step: "ask", restorable: false });
  });

  it("every one is archived: the owner may restore one too, a manager may only add", async () => {
    // Made in the raw layer: the tests below count what the service has recorded.
    const { id } = await getPlatformClient().client.create({
      data: { tenantId, name: "Omega", status: "ARCHIVED", archivedAt: new Date() },
    });
    expect(await clientNeeded(owner)).toEqual({ step: "add", restorable: true });
    // Restoring is `client:delete`, which the manager's role does not hold: no button to a page without the button.
    expect(await clientNeeded(manager)).toEqual({ step: "add", restorable: false });

    // Somebody who sees only the clients given to them would not see the one they add.
    const adds = await customMember("adds", ["client:view", "client:create"], id);
    expect(await clientNeeded(adds)).toEqual({ step: "ask", restorable: false });
    const restores = await customMember("restores", ["client:view", "client:create", "client:delete"], id);
    expect(await clientNeeded(restores)).toEqual({ step: "restore", restorable: true });
    // …and one who may not see clients at all has no page to do either on.
    const blind = await customMember("blind", ["client:create", "client:delete", "client:view_all"], id);
    expect(await clientNeeded(blind)).toEqual({ step: "ask", restorable: false });

    // Another's archived client is not one they could choose.
    await getPlatformClient().memberClient.deleteMany({ where: { tenantId, clientId: id } });
    expect(await clientNeeded(restores)).toEqual({ step: "ask", restorable: false });
    // Out of the way of what the other tests count: nothing of it was in use.
    await getPlatformClient().client.delete({ where: { tenantId_id: { tenantId, id } } });
  });

  it("a project may be made for the clients given to them, not for one they see through a project", async () => {
    // In the raw layer again, and out of the way at the end.
    const db = getPlatformClient();
    const client = (name: string) => db.client.create({ data: { tenantId, name }, select: { id: true } });
    const theirs = await client("Theirs");
    const seen = await client("Seen");
    const project = await db.project.create({
      data: { tenantId, clientId: seen.id, key: "SEEN", name: "Seen" },
      select: { id: true },
    });
    const makes = await customMember("makes", ["client:view", "project:view", "project:create"], theirs.id);
    await db.memberProject.create({ data: { tenantId, memberId: makes.actor.memberId, projectId: project.id } });

    expect((await listClients(makes)).map((c) => c.name)).toEqual(["Seen", "Theirs"]);
    expect(await listProjectClients(makes)).toEqual([{ id: theirs.id, name: "Theirs" }]);
    await notFound(createProject(makes, { clientId: seen.id, key: "MORE", name: "More" }));
    expect((await listProjectClients(owner)).map((c) => c.name)).toEqual(["Seen", "Theirs"]);
    await forbidden(listProjectClients(employee));

    await db.client.update({
      where: { tenantId_id: { tenantId, id: theirs.id } },
      data: { status: "ARCHIVED", archivedAt: new Date() },
    });
    expect(await listProjectClients(makes)).toEqual([]);

    await db.memberProject.deleteMany({ where: { tenantId } });
    await db.project.deleteMany({ where: { tenantId } });
    await db.memberClient.deleteMany({ where: { tenantId, clientId: theirs.id } });
    await db.client.deleteMany({ where: { tenantId, id: { in: [theirs.id, seen.id] } } });
  });

  it("a client's page tells the names of its projects only to a role that may see projects (slice 158)", async () => {
    const db = getPlatformClient();
    const { id } = await db.client.create({ data: { tenantId, name: "Named" }, select: { id: true } });
    await db.project.create({ data: { tenantId, clientId: id, key: "NAMED", name: "Not for everybody" } });
    const read = async (codes: readonly string[]) => {
      const { projects, caps } = await getClient(await customMember(codes.join("+").replaceAll(":", "-"), codes, id), id);
      return { names: projects.map((p) => p.name), tab: caps.viewProjects };
    };
    expect(await read(["client:view"])).toEqual({ names: [], tab: false });
    expect(await read(["client:view", "project:view"])).toEqual({ names: ["Not for everybody"], tab: true });
    await db.project.deleteMany({ where: { tenantId, clientId: id } });
    await db.memberClient.deleteMany({ where: { tenantId, clientId: id } });
    await db.client.deleteMany({ where: { tenantId, id } });
  });
});

describe("create + list + scoping", () => {
  it("owner creates A, B, C (audited); name is the only required field", async () => {
    ids.a = (await createClient(owner, { name: "  Acme AB ", orgNr: "556000-0001", city: "Göteborg" })).id;
    ids.b = (await createClient(owner, { name: "Beta", billingEmail: "Bill@Beta.SE" })).id;
    ids.c = (await createClient(owner, { name: "Gamma" })).id;
    await domain(createClient(owner, { name: "   " }), "NAME_REQUIRED");
    const created = await t.audits("client.created");
    expect(created.map((e) => e.targetId).sort()).toEqual([ids.a, ids.b, ids.c].sort());
    const all = await listClients(owner);
    expect(all.map((c) => c.name)).toEqual(["Acme AB", "Beta", "Gamma"]);
    expect(all.find((c) => c.id === ids.b)?.name).toBe("Beta");
    const b = await getClient(owner, ids.b);
    expect(b.billingEmail).toBe("bill@beta.se");
  });

  it("employee (no client:create) is FORBIDDEN; with zero assignments sees nothing", async () => {
    await forbidden(createClient(employee, { name: "Nope" }));
    expect(await listClients(employee)).toEqual([]);
    await notFound(getClient(employee, ids.a));
  });

  it("assigned to A and B ⇒ sees A and B, never C (list absent, get NOT_FOUND)", async () => {
    const e = t.seats.employee.memberId;
    await assignMemberToClient({ tenantId, actor: manager.actor, memberId: e, clientId: ids.a });
    await assignMemberToClient({ tenantId, actor: manager.actor, memberId: e, clientId: ids.b });
    const rows = await listClients(employee);
    expect(rows.map((c) => c.id).sort()).toEqual([ids.a, ids.b].sort());
    expect(rows.find((c) => c.id === ids.a)?.assignedMembers.map((m) => m.memberId)).toContain(e);
    const a = await getClient(employee, ids.a);
    expect(a.direct).toBe(true);
    expect(a.caps.edit).toBe(false);
    await notFound(getClient(employee, ids.c));
  });
});

describe("company card + INTERNAL-only notes", () => {
  it("client:edit writes only changed fields and audits their names", async () => {
    const r = await updateClient(owner, ids.a, { city: "Göteborg", postalCode: " 411 01 ", countryCode: "se" });
    expect(r.changed.sort()).toEqual(["countryCode", "postalCode"]);
    const again = await updateClient(owner, ids.a, { postalCode: "411 01" });
    expect(again.changed).toEqual([]);
    await domain(updateClient(owner, ids.a, { name: "" }), "NAME_REQUIRED");
    const updated = await t.audits("client.updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]?.metadata).toEqual({ fields: ["countryCode", "postalCode"] });
    const a = await getClient(owner, ids.a);
    expect(a.countryCode).toBe("SE");
  });

  it("employee (no client:edit) is FORBIDDEN on card and notes", async () => {
    await forbidden(updateClient(employee, ids.a, { city: "X" }));
    await forbidden(updateClientNotes(employee, ids.a, "secret"));
  });

  it("notes: audited as client.note_updated with NO value; hidden from non-editors", async () => {
    expect(await updateClientNotes(owner, ids.a, "Pays late; call Eva first.  ")).toEqual({ changed: true });
    expect(await updateClientNotes(owner, ids.a, "Pays late; call Eva first.")).toEqual({ changed: false });
    const notes = await t.audits("client.note_updated");
    expect(notes).toHaveLength(1);
    expect(notes[0]?.metadata).toBeNull();
    expect((await getClient(owner, ids.a)).internalNotes).toBe("Pays late; call Eva first.");
    expect((await getClient(employee, ids.a)).internalNotes).toBeUndefined();
    // Not even the audit row carries the text.
    const raw = await getPlatformClient().auditEvent.findMany({ where: { tenantId } });
    expect(JSON.stringify(raw)).not.toContain("Pays late");
  });
});

describe("contact records (client:manage_contacts; no invites in Phase 2)", () => {
  let contactId: string;

  it("create → NO_ACCESS record, audited contact.created; email unique + validated", async () => {
    contactId = (
      await createContact(owner, ids.a, { name: "Eva Andersson", email: "Eva@Acme.SE", title: "CEO" })
    ).id;
    await domain(createContact(owner, ids.a, { name: "Dup", email: "eva@acme.se" }), "EMAIL_TAKEN");
    // What their sign-in refuses is refused here, or nobody could ever use it.
    for (const email of ["not-an-email", "", "eva@företaget.se", "eva,@acme.se"]) {
      await domain(createContact(owner, ids.a, { name: "Bad", email }), "EMAIL_INVALID");
    }
    await domain(createContact(owner, ids.a, { name: "", email: "x@y.se" }), "NAME_REQUIRED");
    const a = await getClient(owner, ids.a);
    expect(a.contacts).toHaveLength(1);
    expect(a.contacts[0]).toMatchObject({
      email: "eva@acme.se",
      portalStatus: "NO_ACCESS",
      portalProfile: "CONTACT_COLLABORATOR",
    });
    expect((await t.audits("contact.created")).map((e) => e.targetId)).toEqual([contactId]);
    expect((await listClients(owner)).find((c) => c.id === ids.a)?.contactCount).toBe(1);
  });

  it("employee (no client:manage_contacts) is FORBIDDEN", async () => {
    await forbidden(createContact(employee, ids.a, { name: "X", email: "x@acme.se" }));
    await forbidden(updateContact(employee, contactId, { locale: "en" }));
  });

  it("a language is one of the two, or nobody has said (slice 151)", async () => {
    const languageNow = async (id = contactId) => (await getClient(owner, ids.a)).contacts.find((c) => c.id === id)?.locale;
    expect(await languageNow()).toBeNull();
    expect(await updateContact(owner, contactId, { locale: "en" })).toEqual({ changed: ["locale"] });
    expect(await languageNow()).toBe("en");
    expect(await updateContact(owner, contactId, { locale: "en" })).toEqual({ changed: [] });
    // A save of something else says nothing about it, and what neither of us can write in is refused.
    await updateContact(owner, contactId, { title: "CEO & founder" });
    await domain(updateContact(owner, contactId, { locale: "de" }), "INVALID_INPUT");
    await domain(createContact(owner, ids.a, { name: "Uwe", email: "uwe@acme.se", locale: "de" }), "INVALID_INPUT");
    expect(await languageNow()).toBe("en");

    const { id } = await createContact(owner, ids.a, { name: "Sven", email: "sven@acme.se", locale: "sv" });
    expect(await languageNow(id)).toBe("sv");
    await deleteContact(owner, id);
    expect(await updateContact(owner, contactId, { locale: "" })).toEqual({ changed: ["locale"] });
    expect(await languageNow()).toBeNull();
    expect((await t.audits("contact.updated")).map((e) => (e.metadata as { fields: string[] }).fields)).toEqual([["locale"], ["title"], ["locale"]]);
  });

  it("update + delete are audited; delete refused once the contact has portal access", async () => {
    const r = await updateContact(owner, contactId, { title: "CTO", portalProfile: "CONTACT_PRIMARY" });
    expect(r.changed.sort()).toEqual(["portalProfile", "title"]);
    expect((await t.audits("contact.updated")).at(-1)?.metadata).toEqual({
      clientId: ids.a,
      fields: ["title", "portalProfile"],
    });
    await getPlatformClient().contact.update({ where: { id: contactId }, data: { portalStatus: "INVITED" } });
    await domain(deleteContact(owner, contactId), "CONTACT_HAS_ACCESS");
    await getPlatformClient().contact.update({ where: { id: contactId }, data: { portalStatus: "NO_ACCESS" } });
    await deleteContact(owner, contactId);
    expect((await t.audits("contact.deleted")).at(-1)?.targetId).toBe(contactId);
    expect((await getClient(owner, ids.a)).contacts).toEqual([]);
  });
});

describe("archive / restore (client:delete)", () => {
  it("archive hides from the default list, blocks edits, restore brings it back — both audited", async () => {
    await forbidden(archiveClient(employee, ids.b));
    await archiveClient(owner, ids.b);
    expect((await listClients(owner)).map((c) => c.id)).not.toContain(ids.b);
    expect((await listClients(owner, { includeArchived: true })).map((c) => c.id)).toContain(ids.b);
    await domain(updateClient(owner, ids.b, { city: "X" }), "ARCHIVED");
    await domain(createContact(owner, ids.b, { name: "X", email: "x@beta.se" }), "ARCHIVED");
    await unarchiveClient(owner, ids.b);
    expect((await listClients(owner)).map((c) => c.id)).toContain(ids.b);
    expect(await t.audits("client.archived")).toHaveLength(1);
    expect(await t.audits("client.unarchived")).toHaveLength(1);
    // Unknown id ⇒ NOT_FOUND even for the owner (existence never leaks).
    await notFound(archiveClient(owner, randomUUID()));
  });
});

describe("the caps a module switch can close follow it, not the bare permission (2026-09-29)", () => {
  /** A tenant's own switch — the third of the four gates, the one an owner holds. */
  const withModuleOff = async (module: "portal" | "documentation", fn: () => Promise<void>) => {
    const db = getPlatformClient();
    const key = `module.${module}.enabled`;
    await db.tenantPreference.create({ data: { tenantId, key, value: false } });
    try {
      await fn();
    } finally {
      await db.tenantPreference.deleteMany({ where: { tenantId, key } });
    }
  };
  const documentCaps = (c: Awaited<ReturnType<typeof getClient>>) => [
    c.caps.viewDocuments,
    c.caps.uploadDocuments,
    c.caps.editDocuments,
    c.caps.deleteDocuments,
    c.caps.changeDocumentVisibility,
  ];

  it("with every module on, the owner holds both families", async () => {
    const a = await getClient(owner, ids.a);
    expect(a.caps.manageContacts).toBe(true);
    expect(documentCaps(a)).toEqual([true, true, true, true, true]);
    expect(a.caps.viewDocumentsAnyScope).toBe(true);
  });

  it("portal off: no portal verbs — refused by the service too — but the contact RECORD still works (C48); documents untouched", async () => {
    await withModuleOff("portal", async () => {
      const a = await getClient(owner, ids.a);
      expect(a.caps.manageContacts).toBe(false);
      expect(a.caps.manageContactRecords).toBe(true);
      expect(documentCaps(a)).toEqual([true, true, true, true, true]);
      expect(a.caps.edit).toBe(true);

      // The record, end to end, audited as ever (slice 79).
      const { id } = await createContact(owner, ids.a, {
        name: "Nobody",
        email: `nobody-${randomUUID()}@test.invalid`,
      });
      expect((await updateContact(owner, id, { name: "Somebody" })).changed).toEqual(["name"]);
      // The portal verbs keep all four gates: exactly what the tab hides.
      await expect(inviteContact(owner, id)).rejects.toMatchObject({ reason: "DISABLED_BY_TENANT" });
      await expect(setContactPortalAccess(owner, id, "REMOVE")).rejects.toMatchObject({
        reason: "DISABLED_BY_TENANT",
      });
      await deleteContact(owner, id);
      const audited = async (action: string) => (await t.audits(action)).filter((e) => e.targetId === id).length;
      expect([await audited("contact.created"), await audited("contact.updated"), await audited("contact.deleted")]).toEqual([
        1, 1, 1,
      ]);
    });
  });

  it("the record writes still need the permission: an employee is refused with the portal on and off (C48)", async () => {
    const attempt = () =>
      createContact(employee, ids.a, { name: "Nope", email: `nope-${randomUUID()}@test.invalid` });
    await forbidden(attempt());
    await withModuleOff("portal", async () => {
      expect((await getClient(employee, ids.a)).caps.manageContactRecords).toBe(false);
      await forbidden(attempt());
    });
  });

  it("documentation off: no document caps, contacts untouched", async () => {
    await withModuleOff("documentation", async () => {
      const a = await getClient(owner, ids.a);
      expect(documentCaps(a)).toEqual([false, false, false, false, false]);
      // …and no Files tab at all: the layout draws it on this one.
      expect(a.caps.viewDocumentsAnyScope).toBe(false);
      expect(a.caps.manageContacts).toBe(true);
    });
  });
});

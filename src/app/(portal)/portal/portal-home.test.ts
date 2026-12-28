import { createTranslator, NextIntlClientProvider } from "next-intl";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { nameTheAgency } from "@/i18n/agency";
import messages from "@/messages/en.json";
import type { PortalPrincipal } from "@/portal";

/**
 * WHAT THE FRONT PAGE HANDS TO ITS ROWS AND CARDS (slice 151): a project with a
 * row on "Waiting on you" is not one with nothing, and a task that was answered
 * says so on the row it already has. What the rows then draw is
 * `task-list.test.ts`'s.
 */
const reads = vi.hoisted(() => ({
  versions: [] as unknown[],
  deliverables: [] as unknown[],
  toDo: [] as unknown[],
  replies: [] as unknown[],
}));

vi.mock("@/db", () => ({}));
vi.mock("next-intl/server", () => ({
  getTimeZone: async () => "UTC",
  getTranslations: async (namespace: "portal") =>
    createTranslator({ locale: "en", timeZone: "UTC", namespace, messages: nameTheAgency(messages, "Naxdor", "en") }),
}));
vi.mock("@/portal", () => ({ portalReadOrNull: (_label: string, read: () => Promise<unknown>) => read() }));
vi.mock("@/documents/portal", () => ({ listPortalPendingDeliverables: async () => reads.deliverables }));
vi.mock("@/modules/contracts/portal", () => ({ countPortalContractsToSign: async () => 0 }));
vi.mock("@/modules/vault", () => ({ countPortalLoginAsks: async () => 0, portalCanSendLogins: async () => false }));
vi.mock("@/modules/work", async (original) => ({
  ...(await original<typeof import("@/modules/work")>()),
  listPortalTasks: async (_principal: unknown, opts?: { waitingOnYou?: boolean }) =>
    opts?.waitingOnYou ? { projects: reads.toDo, shown: reads.toDo.length, truncated: false } : { projects: [], shown: 0, truncated: false },
  listPortalUpdates: async () => [],
  listPortalAgencyReplies: async () => reads.replies,
}));
vi.mock("@/projects/portal", () => ({
  listPortalPendingVersions: async () => reads.versions,
  listPortalProjects: async () => [],
  listPortalProjectCards: async () =>
    ["WEB", "APP"].map((key) => ({
      id: key,
      key,
      name: `The ${key} project`,
      summary: { phase: null, nextMilestone: null, milestones: { done: 0, total: 0 } },
    })),
}));
vi.mock("./contracts-shown", () => ({ contractsShown: async () => false }));
vi.mock("./portal-frame", () => ({ PortalFrame: ({ children }: { children: ReactNode }) => children }));
vi.mock("./task-done", () => ({ PortalTaskDone: () => null }));

import { PortalHome } from "./portal-home";

const principal: PortalPrincipal = { contactId: "c1", tenantId: "t1", clientId: "k1", gates: {} as PortalPrincipal["gates"] };

/** Each project's card by its key, and the "Waiting on you" above them. */
async function home() {
  const html = renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: "en", timeZone: "UTC", messages: nameTheAgency(messages, "Naxdor", "en") } as ComponentProps<typeof NextIntlClientProvider>,
      await PortalHome({ principal, name: "Anna" }),
    ),
  );
  const [above = "", ...cards] = html.split(/(?=<section data-slot="section-card")/).slice(html.includes("Waiting on you") ? 1 : 0);
  const card = (key: string) => [above, ...cards].find((part) => part.includes(`The ${key} project</a>`)) ?? "";
  return { above, web: card("WEB"), app: card("APP") };
}

const NOTHING = "No tasks or updates to show here yet.";
const project = { id: "WEB", key: "WEB", name: "The WEB project" };
const task = {
  id: "t1",
  title: "Send us the photos",
  category: "PLANNED",
  phase: null,
  targetDate: null,
  completedAt: null,
  markedDoneAt: null,
  assignedToYou: true,
  reply: null,
};
const reply = { taskId: "t1", title: task.title, project: { key: "WEB", name: project.name }, repliedAt: new Date("2026-12-03T12:00:00Z") };

beforeEach(() => {
  reads.versions = [];
  reads.deliverables = [];
  reads.toDo = [];
  reads.replies = [];
});

describe("the client's front page", () => {
  it("says of a project with nothing in it that there is nothing", async () => {
    const { web, app } = await home();
    expect(web).toContain(NOTHING);
    expect(app).toContain(NOTHING);
  });

  it.each([
    ["a version to approve", () => (reads.versions = [{ kind: "version", id: "v1", version: "1.0", title: null, project }])],
    ["a file to approve", () => (reads.deliverables = [{ kind: "deliverable", id: "d1", name: "Logo.pdf", versionNumber: 1, project }])],
    ["a task they were asked to do", () => (reads.toDo = [{ projectId: "WEB", projectKey: "WEB", projectName: project.name, tasks: [task] }])],
    ["an answer from the agency", () => (reads.replies = [reply])],
  ])("does not say it of a project whose row stands above: %s", async (_kind, waits) => {
    waits();
    const { web, app } = await home();
    expect(web).toContain("The WEB project");
    expect(web).not.toContain(NOTHING);
    expect(app).toContain(NOTHING);
  });

  it("gives a task that was answered one row, which says both", async () => {
    reads.toDo = [{ projectId: "WEB", projectKey: "WEB", projectName: project.name, tasks: [task] }];
    reads.replies = [reply];
    const { above } = await home();
    expect(above.match(/data-slot="portal-action-item"/g)).toHaveLength(1);
    expect(above).toContain("To do: Send us the photos");
    expect(above).toContain("Naxdor replied Dec 3, 2026");
  });
});

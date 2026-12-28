import { NextIntlClientProvider } from "next-intl";
import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { nameTheAgency } from "@/i18n/agency";
import messages from "@/messages/en.json";
import type { PortalTask } from "@/modules/work";

vi.mock("@/db", () => ({}));
vi.mock("./task-done", () => ({ PortalTaskDone: () => null }));

import { ProjectTasks, TaskRow, TaskToDoItem } from "./task-list";

/**
 * WHAT A CLIENT'S FRONT PAGE SAYS OF A PROJECT WITH NOTHING ON ITS CARD, and of a
 * task that waits for them twice over (slice 151). It must never say "nothing"
 * where there is something.
 */
const read = (element: ReactElement): string =>
  renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: "en", timeZone: "UTC", messages: nameTheAgency(messages, "Naxdor", "en") } as ComponentProps<typeof NextIntlClientProvider>,
      element,
    ),
  );

const NOTHING = "No tasks or updates to show here yet.";
const project = { projectId: "p1", projectKey: "WEB", projectName: "New website", tasks: [] };
const milestones = (total: number) => ({ phase: null, nextMilestone: null, milestones: { done: 0, total } });

describe("a project's card with nothing on it", () => {
  it("says so, and its name leads to its page", () => {
    const card = read(createElement(ProjectTasks, { project, summary: milestones(0) }));
    expect(card).toContain(NOTHING);
    expect(card).toContain('href="/portal/projects/WEB"');
  });

  it("says nothing of the kind where there is a plan, or more of the project than the card shows", () => {
    expect(read(createElement(ProjectTasks, { project, summary: milestones(2) }))).not.toContain(NOTHING);
    expect(read(createElement(ProjectTasks, { project, more: true }))).not.toContain(NOTHING);
  });
});

describe("a task they were asked to do, and that the agency has answered", () => {
  const task: PortalTask = {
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
  const repliedAt = new Date("2026-12-03T12:00:00Z");

  it("is one row that says both, on the front page and on the project's", () => {
    const rows = [
      read(createElement(TaskToDoItem, { task, projectName: "New website", repliedAt })),
      read(createElement(TaskRow, { task, repliedAt })),
    ];
    for (const row of rows) {
      expect(row.match(/<li/g)).toHaveLength(1);
      expect(row).toContain("Send us the photos");
      expect(row).toContain("Naxdor replied Dec 3, 2026");
    }
  });

  it("does not speak of an answer nobody has given", () => {
    expect(read(createElement(TaskRow, { task }))).not.toContain("replied");
  });
});

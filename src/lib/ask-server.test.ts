import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILD } from "@/config/build";

import { whenServerAnswers } from "./ask-server";
import { setWorkspaceAsked } from "./workspace-watch";

const answers = (body: string, over: object = {}) => ({ ok: true, redirected: false, json: async () => JSON.parse(body), ...over });
const drawn = (build: string) => answers(JSON.stringify({ version: "session", build }));

/** What the listener has been told after each of the server's answers in turn, and how often the server was asked. */
async function told(...replies: (object | Error)[]): Promise<{ heard: string[]; asked: number }> {
  const fetched = vi.fn(async () => {
    const next = replies.shift();
    if (next === undefined || next instanceof Error) throw next ?? new Error("asked too often");
    return next;
  });
  vi.stubGlobal("fetch", fetched);
  const heard: string[] = [];
  whenServerAnswers((answer) => heard.push(answer));
  await vi.advanceTimersByTimeAsync(60_000);
  return { heard, asked: fetched.mock.calls.length };
}

describe("whenServerAnswers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setWorkspaceAsked(false);
  });

  it("says yes once, at the first answer of the app's own, and asks no more", async () => {
    expect(await told(drawn(BUILD))).toEqual({ heard: ["yes"], asked: 1 });
  });

  it("asks again while nobody answers: no connection, a gateway's page, an app whose database is down", async () => {
    const page = answers("<html>");
    const down = answers('{"error":"x"}', { ok: false });
    expect(await told(new TypeError("Failed to fetch"), page, down, drawn(BUILD))).toEqual({ heard: ["yes"], asked: 4 });
  });

  it("tells a page from before a deploy that it is older than who answers", async () => {
    expect(await told(drawn("a newer build"))).toEqual({ heard: ["updated"], asked: 1 });
  });

  it("is sent elsewhere when the session has ended, and asks no more", async () => {
    expect(await told(answers("<html>", { redirected: true }))).toEqual({ heard: ["elsewhere"], asked: 1 });
  });

  it("says nothing in a tab that waits for its member to choose a workspace", async () => {
    setWorkspaceAsked(true);
    expect(await told(drawn(BUILD))).toEqual({ heard: [], asked: 1 });
  });

  it("says nothing once it is stopped", async () => {
    vi.stubGlobal("fetch", async () => drawn(BUILD));
    const heard: string[] = [];
    whenServerAnswers((answer) => heard.push(answer))();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heard).toEqual([]);
  });
});

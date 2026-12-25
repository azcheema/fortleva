import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILD } from "@/config/build";

import { readAgain } from "./read-again";

const json = (body: object, over: object = {}) => ({ ok: true, redirected: false, json: async () => body, ...over });
const drawn = json({ version: "session", build: BUILD });
const signIn = json({}, { redirected: true });

describe("readAgain", () => {
  let page: EventTarget & { visibilityState: string };
  let frame: EventTarget;
  let happened: string[];
  /** What the server says from now on; null is no connection. */
  let says: object | null;

  beforeEach(() => {
    vi.useFakeTimers();
    page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    frame = new EventTarget();
    happened = [];
    says = drawn;
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", frame);
    vi.stubGlobal("fetch", async () => {
      happened.push("asked");
      if (says === null) throw new TypeError("Failed to fetch");
      return says;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const begin = () => readAgain(() => happened.push("read"), () => happened.push("told"));
  /** What happened in that time, from the moment of `first` on. */
  const pass = async (ms: number, first?: () => void) => {
    happened = [];
    first?.();
    await vi.advanceTimersByTimeAsync(ms);
    return happened;
  };
  const focus = () => frame.dispatchEvent(new Event("focus"));
  const show = (state: string) => () => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  };

  it("leaves a save five seconds to be written, and reads once more for one that had to wait", async () => {
    begin();
    expect(await pass(4_900)).toEqual([]);
    expect(await pass(200)).toEqual(["asked", "read"]);
    expect(await pass(14_000)).toEqual([]);
    expect(await pass(2_000)).toEqual(["asked", "read"]);
    expect(await pass(120_000)).toEqual([]);
  });

  it("reads nothing while nobody answers", async () => {
    says = null;
    begin();
    expect(new Set(await pass(60_000))).toEqual(new Set(["asked"]));
    says = drawn;
    expect(await pass(5_000)).toEqual(["asked", "read"]);
  });

  it("does not reload a page from before a deploy: it says so, once", async () => {
    says = json({ version: "session", build: "a newer build" });
    begin();
    expect(await pass(120_000)).toEqual(["asked", "told"]);
  });

  it("signed out: the page stays as it is, and is read once somebody comes back signed in", async () => {
    says = signIn;
    begin();
    expect(await pass(60_000)).toEqual(["asked"]);

    // Back, and still signed out. A tab that is only hidden is nobody back.
    expect(await pass(1_000, focus)).toEqual(["asked"]);
    expect(await pass(1_000, show("hidden"))).toEqual([]);

    says = drawn;
    expect(await pass(1_000, show("visible"))).toEqual(["asked", "read"]);
    expect(await pass(15_000)).toEqual(["asked", "read"]);
    expect(await pass(60_000, focus)).toEqual([]);
  });

  it("does nothing once it is stopped, whatever it was waiting for", async () => {
    begin()();
    expect(await pass(60_000)).toEqual([]);

    const afterFirst = begin();
    expect(await pass(6_000)).toEqual(["asked", "read"]);
    afterFirst();
    expect(await pass(60_000)).toEqual([]);

    says = signIn;
    const waiting = begin();
    expect(await pass(6_000)).toEqual(["asked"]);
    waiting();
    expect(await pass(60_000, focus)).toEqual([]);
  });
});

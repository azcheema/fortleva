import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KEPT_MAX, KeptHold, endWords, keepName, keptName, waitingIn, watchPerson } from "./kept-text";

const SLOT = "ada/update/7";
const never = () => false;

/** A surface that is opened: what it starts from, and what it asks about. */
const opened = (base: string | null, isStored: (words: string) => boolean = never, slot = SLOT) => {
  const hold = new KeptHold<string>();
  const { words, offered } = hold.open(slot, base, isStored);
  return { hold, words, offered, asks: offered?.words ?? null };
};
/** One that was typed in and left. */
const left = (words: string, base: string | null, slot = SLOT) => {
  const { hold } = opened(base, never, slot);
  hold.keep(slot, words, base);
  return hold;
};
const waiting = (slot = SLOT) => waitingIn(slot).map((k) => k.words);

describe("in the browser", () => {
  let leave: () => void;
  beforeEach(() => {
    vi.stubGlobal("window", {});
    leave = watchPerson("ada");
  });
  afterEach(() => {
    leave();
    endWords();
    vi.unstubAllGlobals();
  });

  it("gives back the last words kept, and starts empty after they are sent", () => {
    const hold = left("Hal", "v1");
    hold.keep(SLOT, "Half a sentence", "v1");
    expect(opened("v1")).toMatchObject({ words: "Half a sentence", asks: null });
    hold.drop();
    expect(opened("v1")).toMatchObject({ words: null, asks: null });
  });

  it("lets go of the words left alone the longest, never the ones just typed", () => {
    const first = left("1", null, "first");
    for (let i = 2; i <= KEPT_MAX; i++) left(String(i), null, `slot-${i}`);
    // Typed in again: no longer the oldest.
    first.keep("first", "1 again", null);
    left("x", null, "one more");
    expect(waiting("first")).toEqual(["1 again"]);
    expect(waiting("one more")).toEqual(["x"]);
    expect(waiting("slot-2")).toEqual([]);
    expect(waiting("slot-3")).toEqual(["3"]);
  });

  it("holds nothing after signing out, and keeps nothing until somebody signs in", () => {
    const hold = left("x", null);
    keepName("m1", "Astrid");
    endWords();
    expect(waiting()).toEqual([]);
    expect(keptName("m1")).toBeNull();
    // The page that is closing tries its last save, and that is refused too.
    expect(hold.keep(SLOT, "x", null)).toBe(false);
    expect(hold.aside(SLOT, "y")).toBeNull();
    expect(waiting()).toEqual([]);
    leave();
    leave = watchPerson("bo");
    expect(hold.keep(SLOT, "z", null)).toBe(true);
  });

  describe("another tab", () => {
    /** What a second tab of the same browser would do, through the real channel. */
    const say = (person: string | null) => {
      const tab = new BroadcastChannel("fortleva.words");
      tab.postMessage(person);
      return tab;
    };

    it.each([
      ["signs out", null],
      ["signs somebody else in", "bo"],
    ])("that %s empties this one", async (_, person) => {
      const hold = left("x", null);
      const tab = say(person);
      await vi.waitFor(() => expect(waiting()).toEqual([]));
      expect(hold.keep(SLOT, "x", null)).toBe(false);
      // Ada again: this is her tab once more.
      tab.postMessage("ada");
      await vi.waitFor(() => expect(hold.keep(SLOT, "x", null)).toBe(true));
      tab.close();
    });

    it("that Ada opens leaves her words where they are, and hears whose this one is", async () => {
      left("x", null);
      const tab = new BroadcastChannel("fortleva.words");
      const heard: unknown[] = [];
      tab.onmessage = (event) => heard.push((event as MessageEvent).data);
      tab.postMessage("ada");
      leave();
      leave = watchPerson("ada");
      await vi.waitFor(() => expect(heard).toEqual(["ada"]));
      expect(waiting()).toEqual(["x"]);
      tab.close();
    });
  });

  describe("one surface's hold on its words", () => {
    it("starts from last time's words, and only asks when something newer has been saved", () => {
      left("mine", "v1");
      expect(opened("v1")).toMatchObject({ words: "mine", asks: null });
      expect(opened("v2")).toMatchObject({ words: null, asks: "mine" });
    });

    it("offers nothing that is stored after all: the answer was lost, not the save", () => {
      left("mine", "v1");
      expect(opened("v2", (words) => words === "mine")).toMatchObject({ words: null, asks: null });
      expect(waiting()).toEqual([]);
    });

    it("keeps words on offer while others are typed and saved beside the question", () => {
      left("mine", "v1");
      const { hold } = opened("v2");
      hold.keep(SLOT, "typed since", "v2");
      hold.drop();
      expect(opened("v3")).toMatchObject({ words: null, asks: "mine" });
    });

    it("puts them back over what was typed since, and asks about that in turn", () => {
      left("mine", "v1");
      const { hold, offered } = opened("v2");
      hold.keep(SLOT, "typed since", "v2");
      expect(hold.accept(SLOT, offered!, "v2")?.words).toBe("typed since");
      expect(opened("v2")).toMatchObject({ words: "mine", asks: "typed since" });
    });

    it("throws away the words that were asked about, when others are on offer by now", () => {
      left("the first", "v1");
      const { hold, offered } = opened("v2");
      expect(hold.aside(SLOT, "refused meanwhile")!.words).toBe("refused meanwhile");
      expect(hold.decline(SLOT, offered!)!.words).toBe("refused meanwhile");
      expect(waiting()).toEqual(["refused meanwhile"]);
    });

    it("throws away what was offered, never what was typed since", () => {
      left("mine", "v1");
      const first = opened("v2");
      expect(first.hold.decline(SLOT, first.offered!)).toBeNull();
      expect(opened("v2")).toMatchObject({ words: null, asks: null });

      left("mine", "v1");
      const second = opened("v2");
      second.hold.keep(SLOT, "typed since", "v2");
      expect(second.hold.decline(SLOT, second.offered!)).toBeNull();
      expect(opened("v2")).toMatchObject({ words: "typed since", asks: null });
    });

    it("asks about every text that waits, one after the other", () => {
      left("the first", "v1");
      left("the second", "v2");
      const { hold, words, offered } = opened("v3");
      expect(words).toBeNull();
      expect(offered?.words).toBe("the second");
      const next = hold.decline(SLOT, offered!);
      expect(next?.words).toBe("the first");
      expect(hold.accept(SLOT, next!, "v3")).toBeNull();
      expect(opened("v3")).toMatchObject({ words: "the first", asks: null });
    });

    it("a refusal that comes back to a closed surface does not cost the one open now its words, nor the other way", () => {
      const closed = left("refused later", null);
      closed.drop(); // sent
      const { hold } = opened(null);
      hold.keep(SLOT, "the next one", null);
      closed.keep(SLOT, "refused later", null);
      hold.keep(SLOT, "the next one, longer", null);
      expect(opened(null)).toMatchObject({ words: "the next one, longer", asks: "refused later" });
      // Sent, while the refused one is the newest of the two.
      closed.keep(SLOT, "refused later", null);
      hold.drop();
      expect(waiting()).toEqual(["refused later"]);
    });

    it("words that were refused when others already stood in their place are asked about, and those are what it starts from", () => {
      const { hold } = opened(null);
      hold.keep(SLOT, "written meanwhile", null);
      expect(hold.aside(SLOT, "sent and refused")?.words).toBe("sent and refused");
      hold.keep(SLOT, "written meanwhile, and on", null);
      expect(opened(null)).toMatchObject({ words: "written meanwhile, and on", asks: "sent and refused" });
    });

    it("a save that lands after the surface was left leaves nothing unsaved behind, or only what was typed since", () => {
      left("sent", "v1").landed(SLOT, "sent", "v2");
      expect(opened("v2")).toMatchObject({ words: null, asks: null });

      left("sent and more", "v1").landed(SLOT, "sent", "v2");
      expect(opened("v2")).toMatchObject({ words: "sent and more", asks: null });
    });

    it("nor does it when the same words have been taken up by the next surface meanwhile", () => {
      const first = left("a new template", null);
      const { hold, words } = opened(null);
      hold.keep(SLOT, words!, null);
      first.landed(SLOT, "a new template", "v1");
      expect(waiting()).toEqual([]);
    });

    it("a first save that gives the place its own name takes what was typed since along", () => {
      left("sent and more", null).landed(SLOT, "sent", "v1", "ada/update/8");
      expect(waiting()).toEqual([]);
      expect(opened("v1", never, "ada/update/8")).toMatchObject({ words: "sent and more", asks: null });
    });

    it("takes its words along when the name of the place changes", () => {
      const hold = left("mine", null);
      hold.keep("ada/update/8", "mine", "v1");
      expect(waiting()).toEqual([]);
      expect(waiting("ada/update/8")).toEqual(["mine"]);
    });
  });
});

it("keeps nothing on the server, where the module is every workspace's", () => {
  expect(typeof window).toBe("undefined");
  expect(new KeptHold<string>().keep(SLOT, "x", null)).toBe(false);
  expect(waiting()).toEqual([]);
});

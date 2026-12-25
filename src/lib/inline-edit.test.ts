import { describe, expect, it } from "vitest";

import {
  commitsOn,
  inlineEditInitial,
  inlineEditReducer,
  isActivationKey,
  isUnsaved,
  keepsWords,
  optionLabel,
  returnsFocus,
  sameText,
  sameWords,
  selectsOnFocus,
  shownValue,
  withCurrentOption,
  type InlineEditEvent,
  type InlineEditState,
} from "./inline-edit";

const run = (...events: InlineEditEvent[]): InlineEditState => events.reduce(inlineEditReducer, inlineEditInitial);

/** A field that holds money or hours. */
const runAmount = (...events: InlineEditEvent[]): InlineEditState =>
  events.reduce(inlineEditReducer, { ...inlineEditInitial, amount: true });

/** What the page shows over the server's `saved`. */
const faces = (state: InlineEditState, saved: string) => ({
  shows: shownValue(state, saved),
  refused: isUnsaved(state, saved),
  mode: state.mode,
});

/** Over "Kickoff" on the page, unless a test says otherwise. */
const commit = (value: string, saved = "Kickoff"): InlineEditEvent => ({ type: "commit", value, saved });
const refuse: InlineEditEvent = { type: "refuse", keep: keepsWords("text") };
const refusePick: InlineEditEvent = { type: "refuse", keep: keepsWords("select") };

describe("inline edit state machine", () => {
  it("rests on the server's value, whatever the server says next", () => {
    const s = run();
    expect(faces(s, "Kickoff")).toEqual({ shows: "Kickoff", refused: false, mode: "rest" });
    expect(faces(s, "Kickoff v2")).toEqual({ shows: "Kickoff v2", refused: false, mode: "rest" });
  });

  it("activate opens the editor on the value that is there, and is idempotent", () => {
    const once = run({ type: "activate" });
    expect(faces(once, "Kickoff")).toEqual({ shows: "Kickoff", refused: false, mode: "editing" });
    expect(inlineEditReducer(once, { type: "activate" })).toBe(once);
  });

  it("leaving or cancelling returns to rest on the value that was there", () => {
    for (const type of ["leave", "cancel"] as const) {
      expect(faces(run({ type: "activate" }, { type }), "Kickoff")).toEqual({
        shows: "Kickoff",
        refused: false,
        mode: "rest",
      });
    }
  });

  it("commit shows what was typed until the server's answer to it is drawn", () => {
    const s = run({ type: "activate" }, commit("Kickoff v2"));
    expect(faces(s, "Kickoff")).toEqual({ shows: "Kickoff v2", refused: false, mode: "rest" });
  });

  it("Escape in a second edit keeps the first one, which is still on its way", () => {
    const s = run(commit("Kickoff v2"), { type: "activate" }, { type: "cancel" });
    expect(faces(s, "Kickoff").shows).toBe("Kickoff v2");
  });

  it("a fresh server render is authoritative, and leaves an open control open", () => {
    expect(faces(run(commit("25 000"), { type: "server", value: "25000.00" }), "25000.00")).toEqual({
      shows: "25000.00",
      refused: false,
      mode: "rest",
    });
    // Enter, a typo noticed, opened again at once: the first save's refresh
    // must not close the control over what is being typed.
    const s = run(commit("Kickof"), { type: "activate" }, { type: "server", value: "Kickof" });
    expect(s.mode).toBe("editing");
  });

  it("a typo corrected at once is not put back by the first save's refresh", () => {
    const s = run(commit("Kickof", "Kick-off"), commit("Kickoff", "Kick-off"), { type: "server", value: "Kickof" });
    expect(faces(s, "Kickof").shows).toBe("Kickoff");
    expect(inlineEditReducer(s, { type: "server", value: "Kickoff" })).toEqual(inlineEditInitial);
    // Somebody else's value is news, whatever was typed here before.
    expect(faces(inlineEditReducer(s, { type: "server", value: "Launch" }), "Launch").shows).toBe("Launch");
  });

  it("a value changed and changed back follows the page again, the value in between too", () => {
    for (const s of [
      run(commit("DONE", "TODO"), commit("TODO", "TODO")),
      runAmount(commit("1300", "1200.00"), commit("1 200", "1200.00")),
    ]) {
      expect(s.earlier).toEqual([]);
      expect(faces(inlineEditReducer(s, { type: "server", value: "DONE" }), "DONE").shows).toBe("DONE");
    }
    // In the spelling the page has it in, for that is what will stay there.
    expect(faces(runAmount(commit("1300", "1200.00"), commit("1 200", "1200.00")), "1200.00").shows).toBe("1200.00");
  });

  it("two versions are not one amount: 1.10 over 1.1 is a change, shown and kept when it is refused", () => {
    const s = run(commit("1.10", "1.1"));
    expect(faces(s, "1.1").shows).toBe("1.10");
    expect(faces(inlineEditReducer(s, refuse), "1.1")).toEqual({ shows: "1.10", refused: true, mode: "rest" });
  });

  describe("a refused save", () => {
    it("keeps the words, marked, at rest", () => {
      expect(faces(run({ type: "activate" }, commit("abc"), refuse), "99.00")).toEqual({
        shows: "abc",
        refused: true,
        mode: "rest",
      });
    });

    it("never closes a control opened again in the meantime", () => {
      expect(run(commit("abc"), { type: "activate" }, refuse).mode).toBe("editing");
    });

    it("puts a choice back, and an emptied field", () => {
      expect(faces(run(commit("CLIENT_VISIBLE"), refusePick), "INTERNAL")).toEqual({
        shows: "INTERNAL",
        refused: false,
        mode: "rest",
      });
      expect(faces(run(commit(""), refuse), "Kickoff").shows).toBe("Kickoff");
      // A title of one space is an emptied title: marked, it was a blank cell.
      expect(faces(run(commit(" "), refuse), "Kickoff")).toMatchObject({ shows: "Kickoff", refused: false });
    });

    it("opens again on the refused words, and leaving them alone changes nothing", () => {
      const s = run(commit("abc"), refuse, { type: "activate" });
      expect(shownValue(s, "99.00")).toBe("abc");
      expect(faces(inlineEditReducer(s, { type: "leave" }), "99.00")).toEqual({
        shows: "abc",
        refused: true,
        mode: "rest",
      });
    });

    it("is given up with Escape", () => {
      expect(run(commit("abc"), refuse, { type: "activate" }, { type: "cancel" })).toEqual(inlineEditInitial);
    });

    it("is corrected by the next commit", () => {
      expect(faces(run(commit("abc"), refuse, { type: "activate" }, commit("120")), "99.00")).toEqual({
        shows: "120",
        refused: false,
        mode: "rest",
      });
    });

    it("is no loss when the words are what is stored, until the page brings others", () => {
      // Lost, typed back to what the page shows, and lost again.
      const s = run(commit("abc"), refuse, { type: "activate" }, commit("Kickoff"), refuse);
      expect(faces(s, "Kickoff")).toEqual({ shows: "Kickoff", refused: false, mode: "rest" });
      expect(faces(inlineEditReducer(s, { type: "server", value: "abc" }), "abc")).toEqual({
        shows: "Kickoff",
        refused: true,
        mode: "rest",
      });
    });

    it("outlives somebody else's change to the field", () => {
      const s = run(commit("abc"), refuse, { type: "server", value: "105.00" });
      expect(faces(s, "105.00")).toEqual({ shows: "abc", refused: true, mode: "rest" });
    });

    it("is over once the words turn out to be saved: the answer was lost, not the save", () => {
      expect(run(commit("Kickoff v2"), refuse, { type: "server", value: "Kickoff v2" })).toEqual(inlineEditInitial);
      expect(runAmount(commit("1 200"), refuse, { type: "server", value: "1200.00" })).toEqual({
        ...inlineEditInitial,
        amount: true,
      });
    });
  });

  it("a caller that did not carry the commit out puts the field back", () => {
    expect(run(commit("INTERNAL"), { type: "reset" })).toEqual(inlineEditInitial);
    // …without closing a control the member has opened since.
    expect(run(commit("INTERNAL"), { type: "activate" }, { type: "reset" }).mode).toBe("editing");
  });
});

describe("sameText", () => {
  it("reads a textarea's own newlines as the ones it was given", () => {
    expect(sameText("a\r\nb", "a\nb")).toBe(true);
    expect(sameText("a\nb", "a\n\nb")).toBe(false);
  });
});

describe("sameWords", () => {
  it("knows a value in the spelling the server keeps it in", () => {
    expect(sameWords(" Kickoff ", "Kickoff", false)).toBe(true);
    expect(sameWords("1 200,5", "1200.50", true)).toBe(true);
    expect(sameWords("Kickoff", "Kick-off", true)).toBe(false);
    expect(sameWords("1 200", "1201.00", true)).toBe(false);
    expect(sameWords("", "0", true)).toBe(false);
  });

  it("reads numbers as amounts only where they are amounts", () => {
    expect(sameWords("1.10", "1.1", false)).toBe(false);
    expect(sameWords("0701234567", "701234567", false)).toBe(false);
  });
});

describe("inline edit commit triggers", () => {
  it("mirrors the two events AutoForm already listens for", () => {
    expect(commitsOn("select")).toBe("change");
    expect(commitsOn("text")).toBe("blur");
    expect(commitsOn("multiline")).toBe("blur");
    // AutoForm's isTextField() accepts type="date", so a date posts on blur.
    expect(commitsOn("date")).toBe("blur");
  });

  it("opens on Enter, Space and F2 only", () => {
    for (const key of ["Enter", " ", "Spacebar", "F2"]) expect(isActivationKey(key)).toBe(true);
    for (const key of ["Escape", "Tab", "a", "ArrowDown", "F3"]) expect(isActivationKey(key)).toBe(false);
  });

  it("selects all only where .select() is legal", () => {
    expect(selectsOnFocus("text")).toBe(true);
    expect(selectsOnFocus("multiline")).toBe(true);
    expect(selectsOnFocus("date")).toBe(false);
    expect(selectsOnFocus("select")).toBe(false);
  });

  it("returns focus to the trigger only when the blur named no successor", () => {
    expect(returnsFocus(null)).toBe(true);
    expect(returnsFocus(undefined)).toBe(true);
    expect(returnsFocus({})).toBe(false);
  });
});

describe("optionLabel", () => {
  const options = [
    { value: "INTERNAL", label: "Private to team" },
    { value: "CLIENT_VISIBLE", label: "Client can see" },
  ];

  it("renders the label, not the enum", () => {
    expect(optionLabel(options, "CLIENT_VISIBLE")).toBe("Client can see");
  });

  it("falls back to the raw value rather than rendering nothing", () => {
    expect(optionLabel(options, "MYSTERY")).toBe("MYSTERY");
    expect(optionLabel(undefined, "MYSTERY")).toBe("MYSTERY");
  });
});

describe("withCurrentOption", () => {
  const members = [
    { value: "", label: "Unassigned" },
    { value: "m1", label: "Astrid" },
    { value: "m2", label: "Bo" },
  ];

  it("prepends a held value the options do not offer, labelled", () => {
    // The bug this exists for: `m9` is a DEACTIVATED member, so the
    // options (ACTIVE members) cannot name them. Uncorrected, the
    // trigger announces "m9" and the native select opens on
    // "Unassigned" over a task that is assigned.
    expect(withCurrentOption(members, "m9", "Carola")).toEqual([
      { value: "m9", label: "Carola" },
      ...members,
    ]);
    expect(optionLabel(withCurrentOption(members, "m9", "Carola"), "m9")).toBe("Carola");
  });

  it("leaves the options untouched when the held value is already offered", () => {
    expect(withCurrentOption(members, "m1", "Astrid")).toBe(members);
  });

  it("never prepends NONE — \"\" is always a real option by convention", () => {
    expect(withCurrentOption(members, "", "Unassigned")).toBe(members);
    expect(withCurrentOption([{ value: "a", label: "A" }], "", "anything")).toEqual([
      { value: "a", label: "A" },
    ]);
  });

  it("prepends EXACTLY one option and leaves the rest in order", () => {
    // Stated as an equality, not as a `some()` over a value the fixture
    // never had: the first draft of this asserted that `m9` is absent
    // from the result for held value `m8`, which passes for the identity
    // function and for an unconditional prepend alike (review).
    expect(withCurrentOption(members, "m8", "Dag")).toEqual([
      { value: "m8", label: "Dag" },
      { value: "", label: "Unassigned" },
      { value: "m1", label: "Astrid" },
      { value: "m2", label: "Bo" },
    ]);
  });

  it("does not mutate the options it was given", () => {
    const before = [...members];
    withCurrentOption(members, "m9", "Carola");
    expect(members).toEqual(before);
  });

  it("still returns an option when the caller cannot name the value", () => {
    // Labelled with the raw value, which is ugly and still right: a
    // MISSING option leaves the native select anchored on some other
    // row's value, where one arrow key commits a change nobody chose.
    // Unreachable on the assignee path — see the helper's note.
    expect(withCurrentOption(members, "m9", null)).toEqual([
      { value: "m9", label: "m9" },
      ...members,
    ]);
    expect(withCurrentOption(members, "m9", undefined)[0]).toEqual({ value: "m9", label: "m9" });
    expect(withCurrentOption(members, "m9", "")[0]).toEqual({ value: "m9", label: "m9" });
  });
});

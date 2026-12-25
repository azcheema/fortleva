import { describe, expect, it } from "vitest";

import { fieldMemory, fieldReducer, leaving, type FieldEvent, type FieldMemory } from "./auto-form";

const after = (drawn: string, ...events: FieldEvent[]): FieldMemory => events.reduce(fieldReducer, fieldMemory(drawn));
/** A field that holds money or hours. */
const afterAmount = (drawn: string, ...events: FieldEvent[]): FieldMemory =>
  events.reduce(fieldReducer, fieldMemory(drawn, true));

const drew = (value: string): FieldEvent => ({ type: "drawn", value });
const enters = (value: string): FieldEvent => ({ type: "entered", value });
const sent = (value: string): FieldEvent => ({ type: "sent", value });
const saved = (value: string): FieldEvent => ({ type: "saved", value });
const refused = (value: string): FieldEvent => ({ type: "refused", value, answered: true });
const unheard = (value: string): FieldEvent => ({ type: "refused", value, answered: false });

describe("leaving a field", () => {
  it("saves a change, and nothing when nothing changed", () => {
    const m = after("99", enters("99"));
    expect(leaving(m, "120", null)).toBe("save");
    expect(leaving(m, "99", null)).toBe("untouched");
    expect(leaving(m, "99", "Enter")).toBe("untouched");
  });

  it("does not save again what Enter has just sent", () => {
    expect(leaving(after("99", enters("99"), sent("120")), "120", null)).toBe("untouched");
  });

  it("saves the old value back while its replacement is still on its way", () => {
    expect(leaving(after("99", enters("99"), sent("120"), enters("120")), "99", null)).toBe("save");
  });

  it("reads a textarea's own newlines as the ones it was given", () => {
    expect(leaving(after("a\r\nb", enters("a\nb")), "a\nb", null)).toBe("untouched");
  });

  it("is no change when nothing was typed since a save in another spelling: the page draws the server's", () => {
    const name = after("Kickoff", enters("Kickoff"), sent("Kickoff "), saved("Kickoff "), drew("Kickoff"), enters("Kickoff"));
    expect(leaving(name, "Kickoff", null)).toBe("untouched");
    const price = afterAmount("1200.00", enters("1200.00"), sent("1 200"), saved("1 200"), enters("1200.00"));
    expect(leaving(price, "1200.00", null)).toBe("untouched");
  });

  it("saves words that were typed before the page was alive", () => {
    expect(leaving(after("99", enters("120")), "120", null)).toBe("save");
  });

  it("saves a change also when it is thought to be stored already", () => {
    // Saved, then emptied by something this field was never told of.
    expect(leaving(after("", enters(""), sent("ns1"), saved("ns1"), enters("")), "ns1", null)).toBe("save");
  });
});

describe("a save that did not go through", () => {
  const no = after("99", enters("99"), sent("abc"), refused("abc"), enters("abc"));

  it("is tried once more by Enter, never by being left", () => {
    expect(leaving(no, "abc", null)).toBe("untouched");
    expect(leaving(no, "abc", "Enter")).toBe("save");
  });

  it("is over once the old value is typed back, or with Escape", () => {
    expect(leaving(no, "99", null)).toBe("settled");
    expect(leaving(no, "abc", "Escape")).toBe("settled");
    expect(fieldReducer(no, { type: "settled" }).refused).toBeNull();
  });

  it("nobody answered: the old value typed back is a save, for the server may hold the new one", () => {
    const lost = after("99", enters("99"), sent("120"), unheard("120"), enters("120"));
    expect(leaving(lost, "99", null)).toBe("save");
    expect(leaving(lost, "99", "Escape")).toBe("settled");
    // Answered since, it is an ordinary value again.
    const back = [sent("99"), saved("99"), enters("99")].reduce(fieldReducer, lost);
    expect(leaving(back, "99", null)).toBe("untouched");
  });
});

describe("what the server draws", () => {
  it("is what is stored from then on", () => {
    expect(after("99", drew("105"))).toMatchObject({ stored: "105", refused: null, pending: 0 });
  });

  it("leaves refused words alone, unless they are what is stored after all", () => {
    expect(after("99", sent("120"), unheard("120"), drew("105"))).toMatchObject({ stored: "105", refused: "120" });
    expect(after("99", sent("120"), unheard("120"), drew("120"))).toMatchObject({
      stored: "120",
      refused: null,
      unsure: false,
    });
    // The server keeps an amount its own way; a version is not an amount.
    expect(afterAmount("99.00", sent("1 200"), unheard("1 200"), drew("1200.00")).refused).toBeNull();
    expect(after("8.0", sent("8.10"), unheard("8.10"), drew("8.1")).refused).toBe("8.10");
  });

  it("of a box whose lost answer was a yes, is that it is on: the next save must not switch it off", () => {
    expect(after("off", sent("on"), unheard("on"), drew("on"))).toMatchObject({ stored: "on", refused: null });
  });

  it("is ignored when it is older than a save that has been answered", () => {
    const twice = after("A", sent("B"), saved("B"), sent("C"), saved("C"));
    expect(fieldReducer(twice, drew("B"))).toMatchObject({ stored: "C" });
    expect([drew("B"), drew("C")].reduce(fieldReducer, twice)).toMatchObject({ stored: "C", overtaken: [] });
  });

  it("is news again once a field was changed and changed back: the page shows what is stored", () => {
    for (const back of [
      after("A", sent("B"), saved("B"), sent("A"), saved("A")),
      after("A", sent("B"), sent("A"), saved("B"), saved("A")),
      afterAmount("99.00", sent("120"), sent("99"), saved("120"), saved("99")),
    ]) {
      expect(back.overtaken).toEqual([]);
      expect(fieldReducer(back, drew("B"))).toMatchObject({ stored: "B" });
    }
  });
});

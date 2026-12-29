import { describe, expect, it, vi } from "vitest";

import { linesOf, NAMED_AT_MOST, namedUpTo, readNamed } from "./named-or-counted";

const many = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`);
const lines = (of: Parameters<typeof linesOf<string, string>>[0]) => linesOf(of, (item) => item, (count) => `${count} of them`);

describe("what waits, by name or by number", () => {
  it("names up to three, and says how many when there are more", () => {
    expect(NAMED_AT_MOST).toBe(3);
    expect(lines(namedUpTo([]))).toEqual([]);
    expect(lines(namedUpTo(many(3)))).toEqual(["n0", "n1", "n2"]);
    expect(lines(namedUpTo(many(4)))).toEqual(["4 of them"]);
  });

  it("counts a table's rows only when there are too many to name", async () => {
    const table = (n: number) => (take: number) => Promise.resolve(many(n).slice(0, take));
    const count = vi.fn(() => Promise.resolve(17));
    expect(await readNamed(table(0), count)).toEqual({ count: 0, named: [] });
    expect(await readNamed(table(3), count)).toEqual({ count: 3, named: ["n0", "n1", "n2"] });
    expect(count).not.toHaveBeenCalled();
    expect(await readNamed(table(17), count)).toEqual({ count: 17, named: [] });
    expect(count).toHaveBeenCalledTimes(1);
  });

  it("names more of a kind that no page shows", async () => {
    const read = vi.fn((take: number) => Promise.resolve(many(10).slice(0, take)));
    expect(await readNamed(read, () => Promise.resolve(0), 10)).toEqual({ count: 10, named: many(10) });
    // One more than is named is asked for: that is how it knows there are more.
    expect(read).toHaveBeenCalledWith(11);
    expect(await readNamed((take) => Promise.resolve(many(11).slice(0, take)), () => Promise.resolve(11), 10)).toEqual({ count: 11, named: [] });
    expect(namedUpTo(many(10), 10).named).toHaveLength(10);
    expect(namedUpTo(many(11), 10)).toEqual({ count: 11, named: [] });
  });
});

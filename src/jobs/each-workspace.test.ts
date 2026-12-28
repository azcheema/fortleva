import { afterEach, describe, expect, it, vi } from "vitest";

import { eachWorkspace } from "./each-workspace";

/** How a job goes over all workspaces (slice 152): nobody waits for somebody else's fault, nor always for the same ones. */

const IDS = ["a", "b", "c", "d", "e"];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("eachWorkspace", () => {
  it("visits each of them once; one that fails is counted, and said by its id and the error's name alone", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const visited: string[] = [];
    const went = await eachWorkspace("a-job", IDS, 60_000, async (id) => {
      visited.push(id);
      if (id === "c") throw new TypeError("somebody@example.com");
    });
    expect([...visited].sort()).toEqual(IDS);
    expect(went).toEqual({ failed: 1, outOfTime: false });
    expect(said.mock.calls).toEqual([["a-job: tenant c failed: TypeError"]]);
  });

  it("draws the order anew every time", async () => {
    const first = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const visited: string[] = [];
      await eachWorkspace("a-job", IDS, 60_000, async (id) => void visited.push(id));
      first.add(visited[0]!);
    }
    expect([...first].sort()).toEqual(IDS);
  });

  it("begins no other once its time is up, and says so", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const visited: string[] = [];
    const went = await eachWorkspace("a-job", IDS, 30_000, async (id) => {
      visited.push(id);
      clock.mockReturnValue(visited.length * 15_000);
    });
    expect(visited).toHaveLength(2);
    expect(went).toEqual({ failed: 0, outOfTime: true });
  });
});

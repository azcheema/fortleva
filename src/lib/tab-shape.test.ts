import { describe, expect, it } from "vitest";

import { tabShape } from "./tab-shape";

describe("the shape that stands in while a tab loads", () => {
  it("is the first page's only on the first page", () => {
    for (const first of ["/projects/ACME", "/projects/ACME/", "/clients/01a2c05b-addc-71da-803a-1edba835922c"]) {
      expect(tabShape(first), first).toBe("overview");
    }
    for (const other of ["/projects/ACME/backlog", "/projects/ACME/items/12", "/projects/ACME/updates/new", "/clients/01a2/invoices"]) {
      expect(tabShape(other), other).toBe("rows");
    }
  });

  it("is columns on the board, and on no page that only has the word in its address", () => {
    expect(tabShape("/projects/ACME/board")).toBe("board");
    expect(tabShape("/projects/BOARD")).toBe("overview");
    expect(tabShape("/projects/board/files")).toBe("rows");
  });
});

import { describe, expect, it } from "vitest";

import { NO_PROJECT, startingProject } from "./which-project";

describe("what the files are for, when the page opens", () => {
  const open = [{ id: "site" }, { id: "shop" }];

  it("is no particular project, unless they said which", () => {
    expect(startingProject("", null, open)).toBe(NO_PROJECT);
    expect(startingProject("", NO_PROJECT, open)).toBe(NO_PROJECT);
    expect(startingProject("shop", null, open)).toBe("shop");
  });

  it("is what they had picked before they looked elsewhere, unless they come from a project's own page", () => {
    expect(startingProject("", "site", open)).toBe("site");
    expect(startingProject("shop", "site", open)).toBe("shop");
  });

  it("is asked again when that one is no longer open to them, and never the company instead", () => {
    expect(startingProject("", "closed", open)).toBe("");
    expect(startingProject("", "closed", [])).toBe("");
    // The page they came from had stood open since before it was closed.
    expect(startingProject("closed", null, open)).toBe("");
    expect(startingProject("closed", "site", open)).toBe("");
  });
});

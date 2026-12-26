import { describe, expect, it } from "vitest";

import { errorTag } from "./error-tag";

describe("what a log line may say about an error", () => {
  it("is its name and its code, never its message", () => {
    expect(errorTag(new TypeError("the secret is hunter2"))).toBe("TypeError");
    expect(errorTag(Object.assign(new Error("Anna's shift"), { name: "PrismaClientKnownRequestError", code: "P2002" }))).toBe(
      "PrismaClientKnownRequestError (P2002)",
    );
    expect(errorTag(Object.assign(new Error("x"), { code: 57014 }))).toBe("Error (57014)");
  });

  it("does not take a sentence for a code, and says something of anything thrown", () => {
    expect(errorTag(Object.assign(new Error("x"), { code: "no such person: anna@example.com" }))).toBe("Error");
    expect(errorTag("a string")).toBe("string");
    expect(errorTag(undefined)).toBe("undefined");
  });
});

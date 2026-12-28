import { describe, expect, it } from "vitest";

import { originOf } from "./speed-shapes";

describe("the site a Production URL names", () => {
  it("is its scheme and host, and a port", () => {
    expect(originOf("https://www.example.se/om-oss?a=1")).toBe("https://www.example.se");
    expect(originOf("http://example.se:8080/")).toBe("http://example.se:8080");
    expect(originOf("https://åkeri.example.se")).toBe("https://xn--keri-poa.example.se");
  });

  it("is nothing for what is no web address, or longer than is read", () => {
    for (const none of [null, undefined, "", "example.se", "ftp://example.se", "https://a:b@example.se"]) expect(originOf(none)).toBeNull();
    expect(originOf(`https://example.se/${"a".repeat(2028)}`)).toBe("https://example.se");
    expect(originOf(`https://example.se/${"a".repeat(2030)}`)).toBeNull();
  });
});

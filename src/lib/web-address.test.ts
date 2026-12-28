import { describe, expect, it } from "vitest";

import { hostOf, webAddress } from "./web-address";

const read = (written: unknown, http = false) => webAddress(written, { max: 60, http });

describe("a web address somebody wrote", () => {
  it("is kept as the browser will open it, and given its https where it was left out", () => {
    expect(read("https://naxdor.se/integritet?lang=sv#top")).toBe("https://naxdor.se/integritet?lang=sv#top");
    expect(read("  naxdor.se/integritet ")).toBe("https://naxdor.se/integritet");
    expect(read("staging.naxdor.se:8443/start")).toBe("https://staging.naxdor.se:8443/start");
  });

  it("is a page on a named host, with nobody's name or password in it", () => {
    for (const no of [
      null,
      7,
      "",
      "   ",
      "javascript:alert(1)",
      "data:text/html,x",
      "mailto:info@naxdor.se",
      "ftp://naxdor.se/x",
      "https://me:secret@naxdor.se",
      "https://me@naxdor.se",
      "me:secret@naxdor.se/start",
      "https://localhost/start",
      "just some words",
      "https://",
    ]) {
      expect(read(no, true), JSON.stringify(no)).toBeNull();
    }
  });

  it("may be without a certificate only where that was said", () => {
    expect(read("http://staging.naxdor.se/start")).toBeNull();
    expect(read("http://staging.naxdor.se/start", true)).toBe("http://staging.naxdor.se/start");
  });

  it("is no longer than was allowed, as it was written and as it is kept", () => {
    expect(read(`https://naxdor.se/${"a".repeat(42)}`)).toHaveLength(60);
    expect(read(`https://naxdor.se/${"a".repeat(43)}`)).toBeNull();
    // Ten letters as they are written, sixty as an address carries them.
    expect(read(`https://naxdor.se/${"ö".repeat(10)}`)).toBeNull();
  });
});

describe("where an address leads, for whoever reads it", () => {
  it("is its host, with its port; one that cannot be read is shown as it is, and breaks no page", () => {
    expect(hostOf("https://staging.naxdor.se:8443/start?v=2")).toBe("staging.naxdor.se:8443");
    expect(hostOf("https://%%%/start")).toBe("https://%%%/start");
    expect(hostOf("")).toBe("");
  });
});

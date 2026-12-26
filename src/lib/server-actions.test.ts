import { describe, expect, it } from "vitest";

import { AuthzError } from "@/authz/errors";

import { domainMessageKey, field, tickOf } from "./server-actions";

describe("field", () => {
  const posted = (value: string) => {
    const fd = new FormData();
    fd.set("notes", value);
    return field(fd, "notes");
  };

  it("counts a line break as the one character it was typed as", () => {
    // What a browser's post of "one\ntwo\n\nthree" arrives as.
    expect(posted("one\r\ntwo\r\n\r\nthree")).toBe("one\ntwo\n\nthree");
    expect(posted("one\rtwo")).toBe("one\ntwo");
    expect(posted("one\ntwo ")).toBe("one\ntwo ");
  });

  it("a field that was not posted is null, and an empty one is empty", () => {
    expect(field(new FormData(), "notes")).toBeNull();
    expect(posted("")).toBe("");
  });
});

describe("tickOf", () => {
  it("knows an unticked box from a save that is about another field", () => {
    const fd = new FormData();
    fd.set("allowOverlap", "off");
    fd.set("showIsoWeek", "on");
    expect(tickOf(fd, "allowOverlap")).toBe(false);
    expect(tickOf(fd, "showIsoWeek")).toBe(true);
    // Read as "off", it switched off settings nobody had touched.
    expect(tickOf(fd, "shiftsEnabled")).toBeUndefined();
  });
});

describe("domainMessageKey", () => {
  it("tells a storage that is full from a plan that does not include the thing", () => {
    expect(domainMessageKey(new AuthzError("NOT_ENTITLED", "maxStorageBytes reached (10 bytes, room for 0)"))).toBe("STORAGE_FULL");
    expect(domainMessageKey(new AuthzError("NOT_ENTITLED", "reports"))).toBe("NOT_ENTITLED");
    expect(domainMessageKey(new AuthzError("NOT_ENTITLED"))).toBe("NOT_ENTITLED");
  });
});

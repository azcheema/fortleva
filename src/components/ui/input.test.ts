import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Input } from "./input";

const html = (props: Parameters<typeof Input>[0]): string => renderToStaticMarkup(createElement(Input, props));

describe("Input", () => {
  it("gives a date box a four-digit year, unless it has a last day of its own", () => {
    expect(html({ type: "date" })).toContain('max="9999-12-31"');
    expect(html({ type: "date", max: undefined })).toContain('max="9999-12-31"');
    expect(html({ type: "date", max: "2026-12-25" })).toContain('max="2026-12-25"');
  });

  it("limits nothing else", () => {
    expect(html({ type: "text" })).not.toContain("max=");
    expect(html({})).not.toContain("max=");
  });
});

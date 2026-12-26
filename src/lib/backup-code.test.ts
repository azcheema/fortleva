import { describe, expect, it } from "vitest";

import { asBackupCode } from "./backup-code";

const EN_DASH = String.fromCodePoint(0x2013);
const NO_BREAK_HYPHEN = String.fromCodePoint(0x2011);
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);

describe("a backup code as it was saved", () => {
  it("is left alone when it was typed as it is", () => {
    expect(asBackupCode("aB3dE-fG7hJ")).toBe("aB3dE-fG7hJ");
  });

  it("loses the spaces copied along with it, and gets back the hyphen that was left out", () => {
    expect(asBackupCode("  aB3dE-fG7hJ\n")).toBe("aB3dE-fG7hJ");
    expect(asBackupCode("aB3dE fG7hJ")).toBe("aB3dE-fG7hJ");
    expect(asBackupCode(`aB3dE${NO_BREAK_SPACE}-${NO_BREAK_SPACE}fG7hJ`)).toBe("aB3dE-fG7hJ");
    expect(asBackupCode("aB3dEfG7hJ")).toBe("aB3dE-fG7hJ");
  });

  it("takes the longer dashes a text program makes of a hyphen", () => {
    expect(asBackupCode(`aB3dE${EN_DASH}fG7hJ`)).toBe("aB3dE-fG7hJ");
    expect(asBackupCode(`aB3dE${NO_BREAK_HYPHEN}fG7hJ`)).toBe("aB3dE-fG7hJ");
  });

  it("never touches a capital: it is part of the code", () => {
    expect(asBackupCode("AB3DE-FG7HJ")).toBe("AB3DE-FG7HJ");
  });

  it("makes nothing up: what is not a code is passed on as it is, to be refused", () => {
    expect(asBackupCode("123456")).toBe("123456");
    expect(asBackupCode("aB3dE-fG7h")).toBe("aB3dE-fG7h");
    expect(asBackupCode("")).toBe("");
  });
});

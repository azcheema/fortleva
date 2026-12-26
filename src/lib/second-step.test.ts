import { twoFactor } from "better-auth/plugins";
import { describe, expect, it } from "vitest";

import { OTHERS_STILL_IN, othersStillIn, secondStepRefusal } from "./second-step";

/** Better Auth's own names for its answers. */
const NAMES = Object.keys(twoFactor().$ERROR_CODES);

describe("what a refused second step means", () => {
  it.each([
    ["INVALID_CODE", 401, "wrong"],
    ["INVALID_BACKUP_CODE", 401, "wrong"],
    ["INVALID_TWO_FACTOR_COOKIE", 401, "over"],
    ["TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", 400, "tries"],
    ["ACCOUNT_TEMPORARILY_LOCKED", 429, "locked"],
  ] as const)("%s, which is still a name the library uses", (code, status, meaning) => {
    expect(NAMES).toContain(code);
    expect(secondStepRefusal({ status, code })).toBe(meaning);
  });

  it("our own refusal of a code check with a live session: this browser is signed in already", () => {
    // Never "over", which the console's page answers by signing out: it would
    // end the sign-in the other tab has just finished.
    expect(secondStepRefusal({ status: 403, code: "FACTOR_STEP_UP_ONLY" })).toBe("signedIn");
  });

  it("a limit without a name asks for a wait, and anything else is ours, never a wrong code", () => {
    expect(secondStepRefusal({ status: 429 })).toBe("wait");
    expect(secondStepRefusal({ status: 500 })).toBe("server");
    expect(secondStepRefusal({ status: 409 })).toBe("server");
    expect(secondStepRefusal({ status: 400, code: "BACKUP_CODES_NOT_ENABLED" })).toBe("server");
    expect(secondStepRefusal({ status: 401, code: "toString" })).toBe("server");
  });

  it("an enrolment's answer says it when the other sign-ins are still there, and nothing else reads so", () => {
    expect(othersStillIn({ token: "t", user: {}, [OTHERS_STILL_IN]: true })).toBe(true);
    for (const plain of [{ token: "t", user: {} }, { [OTHERS_STILL_IN]: "yes" }, null, undefined, "x"]) {
      expect(othersStillIn(plain)).toBe(false);
    }
  });
});

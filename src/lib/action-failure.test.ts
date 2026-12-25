import { describe, expect, it } from "vitest";

import { SIGNED_OUT, actionFailure, noteAnswer, onMaybeBehind, signInPath } from "./action-failure";

/** The rejections Next's client really produces, one per meaning. */
describe("actionFailure", () => {
  const failed = (message: string, extra: object = {}) => Object.assign(new Error(message), extra);

  it("knows a session that has ended, from the proxy and from the guards", () => {
    // The proxy's 401: Next throws an error whose message is the body.
    expect(actionFailure(failed(SIGNED_OUT))).toBe("signedOut");
    // A guard inside the action: its digest arrives, its message does not.
    expect(actionFailure(failed("An error occurred in the Server Components render.", { digest: SIGNED_OUT }))).toBe("signedOut");
  });

  it("knows a page older than the deploy it is talking to", () => {
    const stale = failed('Server Action "00ab" was not found on the server.');
    stale.name = "UnrecognizedActionError";
    expect(actionFailure(stale)).toBe("updated");
  });

  it("tells an action that threw from a call nobody answered", () => {
    expect(actionFailure(failed("An error occurred in the Server Components render.", { digest: "2841072364" }))).toBe("server");
    expect(actionFailure(new TypeError("Failed to fetch"))).toBe("unreachable");
    expect(actionFailure(failed("An unexpected response was received from the server."))).toBe("unreachable");
    expect(actionFailure(failed("x", { digest: "" }))).toBe("unreachable");
    expect(actionFailure(undefined)).toBe("unreachable");
    expect(actionFailure("offline")).toBe("unreachable");
  });
});

it("says the page may be behind after a call nobody answered and a save that broke off, and after nothing else", () => {
  let told = 0;
  const stop = onMaybeBehind(() => (told += 1));
  noteAnswer(null, true);
  noteAnswer("signedOut", true);
  noteAnswer("updated", true);
  noteAnswer("server"); // a list that would not load
  expect(told).toBe(0);
  noteAnswer("unreachable");
  noteAnswer("unreachable", true);
  noteAnswer("server", true);
  expect(told).toBe(3);
  stop();
  noteAnswer("unreachable", true);
  expect(told).toBe(3);
});

it("signs a person in again on the plane they were on", () => {
  expect(signInPath("/portal/requests/new")).toBe("/portal/login");
  expect(signInPath("/ops")).toBe("/ops/login");
  expect(signInPath("/projects/ACME")).toBe("/login");
  expect(signInPath("/portalen")).toBe("/login");
});

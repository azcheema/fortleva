/**
 * WHAT A REFUSED CODE MEANS, from the answer the library gave: the second step
 * of a sign-in, and the last one of turning two-factor on. Both sign-in forms said "wrong code" to every one of these, so somebody
 * whose ten minutes were up typed right codes into a page that could no longer
 * take one, with nothing to say so.
 *
 * The names are Better Auth's, and `second-step.test.ts` holds them to its own
 * table: one that is renamed there would otherwise read as our fault.
 */
export type SecondStepRefusal =
  /** Not a code of theirs, or a backup code that has been used. */
  | "wrong"
  /**
   * This sign-in is over: ten minutes since the password, or its person was
   * signed out everywhere meanwhile. While turning two-factor on: nobody is
   * signed in here any more.
   */
  | "over"
  /** This browser is signed in already, from another tab: the code was not looked at. */
  | "signedIn"
  /** Over as well, after five wrong codes. */
  | "tries"
  /** Ten wrong codes in a row, over any number of sign-ins: fifteen minutes' wait. */
  | "locked"
  /** The limit in front of the endpoint. */
  | "wait"
  /** Nothing they typed. */
  | "server";

const BY_CODE: ReadonlyMap<string, SecondStepRefusal> = new Map([
  ["INVALID_CODE", "wrong"],
  ["INVALID_BACKUP_CODE", "wrong"],
  ["INVALID_TWO_FACTOR_COOKIE", "over"],
  // Ours (`src/auth/factor-guard.ts`): a code sent along with a sign-in that stands.
  ["FACTOR_STEP_UP_ONLY", "signedIn"],
  ["TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "tries"],
  ["ACCOUNT_TEMPORARILY_LOCKED", "locked"],
]);

export function secondStepRefusal(error: {
  readonly status: number;
  readonly code?: string | undefined;
}): SecondStepRefusal {
  return BY_CODE.get(error.code ?? "") ?? (error.status === 429 ? "wait" : "server");
}

/**
 * What our hook adds to the answer when two-factor is turned on and the other
 * sign-ins could not be ended (`src/auth/factor-enrolled.ts`).
 */
export const OTHERS_STILL_IN = "othersStillIn";

export const othersStillIn = (answer: unknown): boolean =>
  typeof answer === "object" && answer !== null && Reflect.get(answer, OTHERS_STILL_IN) === true;

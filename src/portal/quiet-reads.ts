import { AuthzError } from "@/authz/errors";

/**
 * THE READS OF A MAIL THAT COUNTS WHAT SOMEBODY'S PORTAL HOLDS (the Monday
 * summary, and the mail of the same day): each of the portal's projections in
 * turn, a REFUSAL counted as "none of that" and kept count of.
 *
 * Only `AuthzError` is swallowed: "you may not see it" is, for a count, "there
 * is none". A dead connection must fail the run, never mail a zero. When
 * `refused()` is every read there was, the person sees no portal at all.
 */
export function quietReads() {
  let n = 0;
  return {
    quiet: async <T>(read: () => Promise<T>): Promise<T | null> => {
      try {
        return await read();
      } catch (e) {
        if (!(e instanceof AuthzError)) throw e;
        n += 1;
        return null;
      }
    },
    refused: () => n,
  };
}

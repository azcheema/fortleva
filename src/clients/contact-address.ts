import { z } from "zod";

import { fail } from "@/lib/domain-error";

/**
 * THE ADDRESS OF A PERSON AT A CLIENT, READ THE WAY THEIR SIGN-IN READS IT,
 * because it is what they will type there. The rule here was looser than the
 * sign-in's: an address with an "å" or a stray comma in it was saved, and
 * invited, and nobody could ever sign in with it.
 */
const schema = z.email().max(254);

/** The address as it is stored: trimmed, in lower case. Anything else is refused in words. */
export function contactAddress(typed: string | null | undefined): string {
  const address = (typed ?? "").trim().toLowerCase();
  if (!schema.safeParse(address).success) fail("EMAIL_INVALID");
  return address;
}

import { isLoopback } from "../config/loopback";

/**
 * WHOEVER ANSWERS HAS TO PROVE TO BE THAT HOST, with a certificate made out to it.
 * Hardly an address asks for that by itself. Neon's say `sslmode=require`, which the
 * driver takes for it today, and at every start it says that its next major version
 * will not; and to one that says nothing it speaks in clear. Then anybody on the way
 * could answer in the database's place, and nothing here would fail.
 *
 * What an address says outright it keeps: `disable`, and `no-verify`, which encrypts
 * and asks for no proof. So does one that stays on this machine and says nothing.
 */
const OUTRIGHT: ReadonlySet<string> = new Set(["disable", "no-verify"]);

/** This machine by any of its names, by none, or as the path of a socket. */
const isHere = (host: string): boolean => host === "" || /^(?:\/|%2f)/i.test(host) || isLoopback(host);

export function provenHost(address: string): string {
  // With nothing between the password and the slash it is no address to `URL`, and one to the driver.
  const readable = [address, address.replace("@/", "@localhost/")].find((form) => URL.canParse(form));
  if (readable === undefined) return address;
  const url = new URL(readable);
  // As the driver reads them: of two the last one counts, and a host among them is the host.
  const last = (key: string): string => url.searchParams.getAll(key).at(-1) ?? "";
  const asked = last("sslmode");
  if (asked === "" ? isHere(last("host") || url.hostname) : OUTRIGHT.has(asked)) return address;
  url.searchParams.set("sslmode", "verify-full");
  return readable === address ? url.toString() : url.toString().replace("@localhost/", "@/");
}

/**
 * The same in the words of Prisma's own programs (`prisma.config.ts`). To them
 * `require` is encrypted and no more: a migration went to a server whose certificate
 * was made out to somebody else (measured with Prisma 7.10). `verify-full` they do not
 * know, and go on without encryption where there is none. `sslaccept=strict` they do.
 *
 * AND THEY WAIT HALF A MINUTE for an answer, not the five seconds they would by
 * themselves: a database that had been asleep had not answered by then (2026-12-27),
 * and all they said was that it could not be reached.
 */
export function provenForMigrations(address: string): string {
  const proven = provenHost(address);
  if (!URL.canParse(proven)) return proven;
  const url = new URL(proven);
  if (url.searchParams.get("sslmode") !== "verify-full") return proven;
  url.searchParams.set("sslmode", "require");
  if (!url.searchParams.has("sslaccept")) url.searchParams.set("sslaccept", "strict");
  if (!url.searchParams.has("connect_timeout")) url.searchParams.set("connect_timeout", "30");
  return url.toString();
}

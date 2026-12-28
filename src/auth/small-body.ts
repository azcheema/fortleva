import { readCappedText } from "@/lib/capped-body";

/** Eight kilobytes. What a sign-in, a new account or a reset sends is a few hundred bytes. */
export const AUTH_BODY_MAX = 8 * 1024;

/**
 * A SIGN-IN'S DOOR READS A SMALL BODY. The library parses the addresses in a
 * request (`callbackURL` and its like) before any check of ours, and what the
 * built-in parser takes grows with the SQUARE of the accents in a host name: one
 * request of a megabyte, from anybody at all, would have held the server for
 * minutes, for every workspace on it (slice 151's fifth review; measured: an
 * eighth of a second for 64 kilobytes, four times that for twice as many, and an
 * address is parsed four times).
 *
 * A request without a body goes on as it came. The others go on as BYTES: given
 * a string, `Request` would invent a content type the sender did not name, and
 * the library answers a type it does not know with 415.
 */
export function withSmallBody(handler: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.body === null) return handler(request);
    const text = await readCappedText(request, AUTH_BODY_MAX);
    if (text === null) return new Response(null, { status: 413 });
    return handler(
      new Request(request.url, { method: request.method, headers: request.headers, body: new TextEncoder().encode(text) }),
    );
  };
}

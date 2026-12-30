import { safeNext } from "./safe-next";

/**
 * WHOSE PAGE ASKED FOR THIS (C122, 2026-12-30), for a GET that WRITES.
 *
 * The browser says so itself, in `Sec-Fetch-Site`, a header no page's script
 * can set. Two of its answers are the person's own doing: `same-origin`, a link
 * or a script on a page of ours, and `none`, an address typed or a bookmark.
 * Everything else is somebody else's page. **`same-site` too:** the app shares
 * its registered domain with a website, whose pages are not ours, and
 * `SameSite=Lax` holds back nothing that comes from there.
 *
 * There are few of these GETs, and what they write stands in the log under the
 * member's name: a file handed out (`crossSiteRefusal`; a draft contract's
 * preview writes nothing and asks as well), and what an hour costs, which two
 * pages show because the address says `?cost=1`. Nobody else's page can read
 * the answer, but it could have the row written. `asked-by-us.test.ts` finds
 * the next one.
 *
 * A page that turns an ask away gives up the ADDRESS too. With the ask still in
 * it, the next redraw would come from our own page, and be answered.
 *
 * A browser that does not say (none current) is let through rather than locked
 * out, so this is never the only door: the permission and the code from the
 * phone stand behind it. A POST has its exact origin checked already, by Next
 * and by Better Auth, and the vault asks for more than this
 * (`src/app/api/vault/respond.ts`).
 */
export function askedByUs(headers: Pick<Headers, "get">): boolean {
  const from = headers.get("sec-fetch-site");
  return from === null || from === "same-origin" || from === "none";
}

/** How every page of ours is spelt: words and ids, one slash before each, and capitals in a project's key alone. */
const AS_OURS = /^(?:\/projects\/[A-Z0-9]+|\/[a-z0-9-]+)(?:\/[a-z0-9-]+)*(?:[?#]|$)/;
/** Longer than any address of ours. Asks are taken out one at a time, and a megabyte of them took over a minute. */
const LONGEST = 2_000;

/**
 * WHERE A PAGE OF OURS GOES BY ITSELF when an address tells it to (`inbox/open`,
 * from the link in a mail). What stands there is asked for by our own page,
 * whoever wrote the address. So it is a page, never a file (`safeNext` brings a
 * file's address to the page it stands on), and without an ask.
 *
 * AND SPELT AS OURS ARE, or it is `fallback`: `/time/export/` is the file
 * `/time/export` too, and so may be a spelling nobody here has thought of
 * (`asRouted` has those we know).
 *
 * Every other place that goes where an address says waits for a password or a
 * code first.
 */
export function nextByItself(requested: string | null, fallback: `/${string}`): string {
  const to = safeNext(requested, fallback);
  if (to.length > LONGEST || !AS_OURS.test(to)) return fallback;
  const url = new URL(to, "http://here.invalid");
  if (!url.searchParams.has("cost")) return to;
  url.searchParams.delete("cost");
  return url.pathname + url.search + url.hash;
}

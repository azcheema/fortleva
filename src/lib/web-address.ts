/**
 * A WEB ADDRESS SOMEBODY WROTE, AS IT IS LINKED FOR A CLIENT — or null for
 * anything that is not one: a page on a named host, with nobody's name or
 * password in it (`https://me:secret@staging.example.com` would hand the client
 * the agency's own way in). An address written as people write one,
 * "naxdor.se/integritet", is given its https here.
 *
 * `http` admits an unencrypted page too: many a site that is still being built
 * has no certificate yet.
 */
export function webAddress(raw: unknown, opts: { readonly max: number; readonly http?: boolean }): string | null {
  if (typeof raw !== "string") return null;
  const written = raw.trim();
  if (written === "" || written.length > opts.max) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(written) ? written : `https://${written}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(opts.http && url.protocol === "http:")) return null;
  if (url.username !== "" || url.password !== "" || !url.hostname.includes(".")) return null;
  // Longer than it was written, once the letters an address does not carry are spelled out.
  return url.href.length > opts.max ? null : url.href;
}

/** Where such an address leads, for whoever reads it: its host. One from another hand that is no address is shown as it is, not thrown over. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

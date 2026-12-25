import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SERVER_ACTION_HEADER } from "@/lib/action-failure";

/** What a download action answers `<DownloadForm>`: where the file is, or why there is none. */
export type DownloadAnswer = { readonly url: string } | { readonly ok: false; readonly message: string };

/**
 * SEND THE BROWSER TO A FILE: a short-lived link to the storage, which it
 * saves rather than opens (`Content-Disposition: attachment`, SECURITY.md §5).
 *
 * A form posted before the page's script ran is redirected there. A call from
 * the script is told the ADDRESS, and `<DownloadForm>` goes to it. Never a
 * redirect: Next takes an action's redirect to another host for the page's own
 * new address and waits to be replaced by it, which a saved file never does —
 * so the next action on that page was posted to the storage and refused, and a
 * client who had downloaded a contract could not sign it until a reload.
 */
export async function toDownload(url: string): Promise<DownloadAnswer> {
  if (!(await headers()).has(SERVER_ACTION_HEADER)) redirect(url);
  return { url };
}

/**
 * THERE IS NO FILE, told the same two ways: `message` to the page's script, or
 * `back` — the page, with the refusal's code in its address — for a press made
 * before it ran. An action's redirect has Next draw the page it stands on
 * afresh, with the month's report or the signer's name half typed on it.
 */
export async function noDownload(message: string, back: string): Promise<DownloadAnswer> {
  if (!(await headers()).has(SERVER_ACTION_HEADER)) redirect(back);
  return { ok: false, message };
}

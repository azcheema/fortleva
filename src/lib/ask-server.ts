import { BUILD, DEPLOYMENT } from "@/config/build";

import { isWorkspaceAsked } from "./workspace-watch";

/** How long to wait before a server that did not answer is asked once more. */
const ASK_AGAIN_MS = 5_000;

/**
 * `/api/version`, asked as Next asks for a page: of the deployment that drew
 * this one, while the host still keeps it.
 */
export const fetchVersion = (scope: string): Promise<Response> =>
  fetch(`/api/version?scope=${scope}`, {
    cache: "no-store",
    ...(DEPLOYMENT ? { headers: { "x-deployment-id": DEPLOYMENT } } : {}),
  });

export type ServerAnswer = "yes" | "updated" | "elsewhere";

/**
 * WOULD THE SERVER DRAW A PAGE IF IT WERE ASKED FOR ONE? To be asked before a
 * `router.refresh()` nobody pressed for: Next answers a page it cannot fetch by
 * sending the browser there, and the browser's own error page takes everything
 * typed on this one with it.
 *
 *  - `yes` — the session holds and the database answers (`/api/version`).
 *  - `updated` — so they do, for a newer version than the one this page is from:
 *    a refresh would load the whole page again, which is for the person to do
 *    (`useTellUpdated`).
 *  - `elsewhere` — somebody answered, and would send this session to another
 *    page: the sign-in form.
 *  - `nobody` — no answer, an error, or somebody else's page: offline, a
 *    gateway, a database that is down.
 */
async function askServer(): Promise<ServerAnswer | "nobody"> {
  try {
    const answer = await fetchVersion("session");
    if (answer.redirected) return "elsewhere";
    const { build } = (await answer.json()) as { build?: unknown };
    if (!answer.ok || typeof build !== "string") return "nobody";
    return build === BUILD ? "yes" : "updated";
  } catch {
    return "nobody";
  }
}

/**
 * Asks until somebody answers, and says what. The function it returns stops it. In a tab
 * that waits for its member to choose a workspace it says nothing: they get a fresh page
 * with their answer.
 */
export function whenServerAnswers(then: (answer: ServerAnswer) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ask = async () => {
    const answer = await askServer();
    if (stopped) return;
    if (answer === "nobody") timer = setTimeout(ask, ASK_AGAIN_MS);
    else if (!isWorkspaceAsked()) then(answer);
  };
  void ask();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

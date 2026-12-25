/**
 * WHICH BUILD OF THE APP THIS CODE IS FROM: one random id a build, written into
 * the server's and the browser's code alike (`env` in `next.config.ts`).
 * `/api/version` answers with the server's; a page whose own is another was
 * opened before a deploy, and Next answers a refresh there by loading the whole
 * page again, with everything typed on it gone. Not the commit: Next takes a
 * new id for every build, also when the same commit is built twice.
 *
 * Read in the browser, so nothing here may import anything (`./view-as.ts` says
 * what that cost).
 */
export const BUILD: string = process.env["FORTLEVA_BUILD"] ?? "";

/**
 * The deployment that drew the page, where the host keeps older ones answering
 * (Vercel's Skew Protection, RUNBOOK §11). Next names it on every request of
 * its own, and on none of ours.
 */
export const DEPLOYMENT: string | null = process.env["NEXT_DEPLOYMENT_ID"] || null;

import { NextResponse } from "next/server";

import { runsOnTimers } from "@/config";
import { readVitals } from "@/db";
import { watch } from "@/lib/health";

/**
 * GET /api/health (slice 146) — is Fortleva well? 200 `{ ok: true, failing:
 * null }`, or 503 naming the first thing that is wrong: `database`, `jobs`
 * (the hourly run has not finished for three hours) or `mail` (a mail of two
 * hours ago has not gone out, nor any after it, or what was given up since says
 * that none does). `src/lib/health.ts` and `src/db/health.ts` have the rules,
 * RUNBOOK §11 the service that is to ask.
 *
 * Open to anybody, as the proxy lists it, and it says nothing worth hiding.
 * On a deployment that has just been set up it says `jobs` until the first
 * hourly run has finished.
 */
const failing = watch(() => readVitals(), runsOnTimers);

export async function GET(): Promise<NextResponse> {
  const what = await failing();
  return NextResponse.json(
    { ok: what === null, failing: what },
    { status: what === null ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}

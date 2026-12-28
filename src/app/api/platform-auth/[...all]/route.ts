import { toNextJsHandler } from "better-auth/next-js";

import { platformAuth } from "@/auth/platform";
import { withSmallBody } from "@/auth/small-body";

const handlers = toNextJsHandler(platformAuth.handler);

export const GET = handlers.GET;

/** Every POST reads a small body only (`src/auth/small-body.ts`). */
export const POST = withSmallBody(handlers.POST);

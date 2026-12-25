import { randomUUID } from "node:crypto";

import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

import { SECURITY_HEADERS, SHARE_PAGE_HEADERS } from "./src/config/security-headers";

// Build parallelism knob for a memory-starved machine: `NEXT_BUILD_CPUS=2
// pnpm build` caps the compile/static-generation workers (each is a Node
// process that dies with Windows' fail-fast 0xC0000409 when the commit
// limit is reached — PLAN §0 trap, 2026-08-21). Unset = Next's default.
const buildCpus = Number(process.env["NEXT_BUILD_CPUS"]);
const experimental: NextConfig["experimental"] = {
  // Since 16.4 `next dev` writes a second block of its own into AGENTS.md, and
  // a coding agent's build EXITS 1 once an advisory names the installed
  // version. The weekly audit (.github/workflows/audit.yml) is what says so.
  agentUpgrade: false,
  ...(Number.isInteger(buildCpus) && buildCpus > 0 ? { cpus: buildCpus } : {}),
};

// One id a build, for `src/config/build.ts`. It goes by `process.env` because
// Next reads this file in several processes, and the others inherit this one's.
const build = (process.env["FORTLEVA_BUILD"] ??= randomUUID());

const nextConfig: NextConfig = {
  reactCompiler: true,
  env: { FORTLEVA_BUILD: build },
  experimental,
  // `next dev` prints every server action's ARGUMENTS by default — a device's
  // push endpoint and keys (Phase 5 slice 106), and before them a vault
  // login's typed secret — into the terminal. Off: the security review's nit.
  logging: { serverFunctions: false },
  // Every path, every response: no page of the app may be framed
  // (src/config/security-headers.ts says why — the vault, first).
  headers() {
    return Promise.resolve([
      { source: "/:path*", headers: [...SECURITY_HEADERS] },
      // A share link's page holds its token in its URL (slice 90).
      { source: "/portal/share/:path*", headers: [...SHARE_PAGE_HEADERS] },
    ]);
  },
  // An invoice's PDF is drawn with Inter's TTFs read from disk at render
  // (src/modules/invoicing/pdf/invoice-pdf.tsx, Phase 4 slice 108); a path
  // built at runtime is invisible to the tracer, so the folder is named for
  // every route that can make one — the invoice pages and their actions, and
  // the jobs route's backstop for a PDF its issue did not make.
  outputFileTracingIncludes: {
    "/invoices/**": ["./src/modules/invoicing/pdf/fonts/*.ttf"],
    // Phase 4 slice 112: a contract draft's preview PDF (the same Inter files,
    // `src/lib/pdf-fonts.ts`).
    "/contracts/**": ["./src/modules/invoicing/pdf/fonts/*.ttf"],
    // Slice 112b2: the signed copy is drawn when the client signs, inside the
    // portal contract page's action (`sign-announce.ts`).
    "/portal/contracts/**": ["./src/modules/invoicing/pdf/fonts/*.ttf"],
    // Phase 7 slice 119: the monthly report Fortleva makes is drawn by the
    // client's Reports tab's action (`src/documents/pdf/made-report-pdf.tsx`).
    "/clients/**": ["./src/modules/invoicing/pdf/fonts/*.ttf"],
    "/api/jobs/run": ["./src/modules/invoicing/pdf/fonts/*.ttf"],
  },
  // CI already runs `next typegen && tsc --noEmit` over this exact
  // tsconfig project, in the isolation job that the e2e job `needs:`.
  // `next build` then runs tsc over the whole project a SECOND time
  // (28 s measured on run 34155378723: "Compiled successfully in 44s"
  // at 19:29:06, "Generating static pages" at 19:29:34), which buys
  // nothing and is billed. Next 16 already dropped lint-during-build
  // (node_modules/next/dist/docs/app/guides/upgrading/version-16.md),
  // so this is the remaining duplicate.
  //
  // TWO conditions, and BOTH are load-bearing. The bypass must be
  // bound to the one build that has a compensating typecheck in front
  // of it — ci.yml's `e2e` job, whose `needs: [isolation]` puts
  // `pnpm typecheck` over this same tsconfig project immediately before
  // it — and neither condition achieves that alone:
  //
  //   • `CI` would be wrong outright: every hosted build platform
  //     exports CI=true (Vercel, Netlify, Coolify, Kamal), so the
  //     bypass would escape into deploy builds. Not used.
  //   • `GITHUB_ACTIONS` alone is too broad — true in EVERY workflow,
  //     so a deploy.yml added next year that runs `pnpm build` would
  //     silently ship unchecked types.
  //   • `NEXT_SKIP_TYPECHECK` alone is FORGEABLE. `next build` calls
  //     `loadEnvConfig` BEFORE it loads this file (next/dist/build/
  //     index.js — "so they are available in next.config.js"), so an
  //     untracked `.env.local`, or a deploy platform's env panel, could
  //     set it and disable the type pass on exactly the builds with no
  //     compensating check. playwright.config.ts's dotenv load would
  //     carry it into the local webServer child too.
  //
  // GITHUB_ACTIONS is injected by the runner and is not something a
  // dotenv file in this repo can produce; NEXT_SKIP_TYPECHECK is
  // declared on exactly one job. Requiring both means the bypass needs
  // the runner AND that job. Every other build — local, deploy, a
  // workflow someone adds next year — typechecks by default, which is
  // the safe direction to fail in.
  //
  // Both compared to strings rather than coerced, so a stray
  // `NEXT_SKIP_TYPECHECK=0` does not read as true.
  //
  // If ci.yml's typecheck step or the e2e job's `needs: [isolation]`
  // edge ever goes, drop the env var in the same commit.
  typescript: {
    ignoreBuildErrors:
      process.env["NEXT_SKIP_TYPECHECK"] === "1" &&
      process.env["GITHUB_ACTIONS"] === "true",
  },
};

// Locale is resolved per request in src/i18n/request.ts (no locale
// segment in URLs — ARC-14, UI.md §8).
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { moduleRefsOf, walkSourceFiles } from "@/db/boundary-scan";

/**
 * WHAT A CLIENT'S PAGE READS OF THE WORKSPACE AS THE SYSTEM (slice 151;
 * SECURITY.md §5.1 rule 2). `src/portal/agency.ts` says why that read is safe:
 * by what it asks for, and by who asks. Both are written down here, so that a
 * column, a setting or a page more is a decision and not an edit.
 */
const SRC = join(process.cwd(), "src");
const read = (file: string): string => readFileSync(join(SRC, file), "utf8");

describe("the agency as its clients are shown it", () => {
  it("is the workspace's name and two of its settings, and nothing else is read", () => {
    const source = read("portal/agency.ts");
    const all = (re: RegExp) => [...source.matchAll(re)].map((m) => m[1]!.trim());
    expect(all(/\btx\.(\w+\.\w+)\(/g)).toEqual(["tenant.findUniqueOrThrow", "tenantPreference.findMany"]);
    expect(all(/select: \{([^}]*)\}/g)).toEqual(["name: true", "key: true, value: true"]);
    expect(source).toContain("where: { tenantId, key: { in: [REPLY_TO_KEY, PORTAL_PREF_KEYS.privacyUrl] } }");
    expect(source).not.toMatch(/Raw|include:/);
  });

  it("is asked for by the pages a client opens and by the portal's sentences", () => {
    const askers = walkSourceFiles(SRC).filter(
      (f) =>
        !/\.(?:db)?test\.tsx?$/.test(f) &&
        read(f).includes("portal/agency") &&
        moduleRefsOf(read(f), f).some((ref) => ref.bindsValue && ref.specifier === "@/portal/agency"),
    );
    expect(askers.sort()).toEqual([
      "app/(portal)/portal/emails/page.tsx",
      "app/(portal)/portal/invite/[token]/page.tsx",
      "app/(portal)/portal/portal-frame.tsx",
      "app/(portal)/portal/reset-password/[token]/page.tsx",
      "app/(portal)/portal/unsubscribe/[token]/page.tsx",
      "i18n/resolve.ts",
    ]);
  });
});

import { ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { requireMemberSession } from "@/auth/session";
import { effectivePermissions } from "@/authz/authorize";
import { Page, PageHeader, SectionCard } from "@/components/semantic";
import { NavIcon } from "@/components/shell/nav-icon";
import { withTenant } from "@/db";
import { accessibleCodes } from "@/entitlements/resolver";
import { getActiveMembership, mfaStateOf } from "@/members/tenant-context";

import { SETTINGS, SETTINGS_AREAS, SETTINGS_CODES, visibleNav } from "../nav";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("nav");
  return { title: t("settings") };
}

/**
 * /settings (founder decision C120 (a)): everything that is set up once, on one
 * page, each with a line saying what it is for. It stood in the menu before, as
 * fifteen words under a sixteenth.
 *
 * Only what the member may open is here, by the very codes the menu asked — an
 * entry and its page agree. Everybody has something: their own account and
 * their own notices.
 */
export default async function SettingsPage() {
  const session = await requireMemberSession();
  const membership = await getActiveMembership(session);
  const t = await getTranslations("settings.index");
  const tNav = await getTranslations("nav");

  const { held, seesCosts } = membership
    ? await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => ({
        held: await accessibleCodes(tx, membership.tenantId, { memberId: membership.memberId, mfa: mfaStateOf(session) }, SETTINGS_CODES),
        // Held, with or without a fresh code: the page it leads to asks for that. Here it is half a line of text.
        seesCosts: (await effectivePermissions(tx, membership.memberId)).has("rate:view_cost"),
      }))
    : { held: new Set<string>(), seesCosts: false };
  const entries = visibleNav(SETTINGS, (code) => held.has(code));

  return (
    <Page width="form">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="mt-6 flex flex-col gap-4">
        {SETTINGS_AREAS.map((area) => {
          const here = entries.filter((e) => e.area === area);
          if (here.length === 0) return null;
          return (
            <SectionCard key={area} title={t(`areas.${area}`)} contentClassName="p-0">
              <ul className="divide-y divide-border">
                {here.map((e) => (
                  <li key={e.id}>
                    <Link
                      href={e.href}
                      data-setting={e.id}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <NavIcon name={e.icon} className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{tNav(e.labelKey)}</span>
                        <span className="block text-xs text-muted-foreground">
                          {/* One line per entry: `settings.index.what`, by its id (`nav.test.ts` holds the two together).
                              Hourly rates' names what an hour costs you too, for those who are shown it. */}
                          {e.id === "rates" && !seesCosts ? t("ratesWithoutCost") : t(`what.${e.id}` as Parameters<typeof t>[0])}
                        </span>
                      </span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            </SectionCard>
          );
        })}
      </div>
    </Page>
  );
}

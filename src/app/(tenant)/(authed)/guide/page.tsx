import { ArrowRightIcon, ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { requireMemberSession } from "@/auth/session";
import { GuideQuestion, onScreen } from "@/components/guide-question";
import { Page, PageHeader, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { accessibleCodes, moduleOpenForMember } from "@/entitlements/resolver";
import { quoted, type Says } from "@/lib/guide-words";
import { getActiveMembership, mfaStateOf } from "@/members/tenant-context";

import { flatNav, NAV, RAIL_CODES, visibleNav } from "../nav";
import { GUIDE_CODES, GUIDE_GROUPS, inTwoColumns, isFor, JOB, QUESTIONS, type Way } from "./guide";
import { GuidePicture } from "./picture";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("guide");
  return { title: t("title") };
}

/**
 * /guide (founder decision C120 (d)): the whole system on one page, for somebody
 * who has never been shown it. How things hang together, a job from its first day
 * to its last, and short answers to what one asks.
 *
 * Everybody has it, and each reads there what they themselves may do: the texts
 * by the codes in `guide.ts`, and every way out of them by the menu's own answer
 * (`visibleNav`), so that no button here leads to a page that turns them away.
 */
export default async function GuidePage() {
  const session = await requireMemberSession();
  const membership = await getActiveMembership(session);
  const t = await getTranslations("guide");
  const tAll = await getTranslations();

  // In sequence, as every question about what somebody may do.
  const { held, portal } = membership
    ? await withTenant(membership.tenantId, { type: "member", id: membership.memberId }, async (tx) => {
        const actor = { memberId: membership.memberId, mfa: mfaStateOf(session) };
        const codes = [...new Set([...GUIDE_CODES, ...RAIL_CODES])];
        const held = await accessibleCodes(tx, membership.tenantId, actor, codes);
        return { held, portal: await moduleOpenForMember(tx, membership.tenantId, "portal") };
      })
    : { held: new Set<string>(), portal: false };

  const pages = new Map(flatNav(visibleNav(NAV, (code) => held.has(code))).map((entry) => [entry.id, entry]));
  const wayTo = (go: Way | undefined) => {
    const entry = go && pages.get(go.page);
    return entry ? { href: go.at ? `${entry.href}#${go.at}` : entry.href, page: tAll(`nav.${entry.labelKey}`) } : null;
  };
  const words = (says: Says) => quoted(says, (path) => tAll(path as Parameters<typeof tAll>[0]));

  const job = JOB.flatMap((step) => {
    const way = isFor(step, held, portal) ? wayTo(step.go) : null;
    return way ? [{ ...step, way }] : [];
  });
  const questions = QUESTIONS.filter((q) => isFor(q, held, portal));
  const groups = GUIDE_GROUPS.map((group) => ({ group, here: questions.filter((q) => q.group === group) })).filter(
    ({ here }) => here.length > 0,
  );

  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="@container mt-6 flex flex-col gap-6">
        <div className="grid items-start gap-4 @4xl:grid-cols-5">
          <SectionCard title={t("picture.title")} className={job.length > 0 ? "@4xl:col-span-3" : "@4xl:col-span-5"}>
            <GuidePicture held={held} portal={portal} />
          </SectionCard>
          {job.length > 0 ? (
            <SectionCard title={t("job.title")} className="@4xl:col-span-2" contentClassName="p-0">
              <ol data-slot="guide-job" className="divide-y divide-border">
                {job.map((step, i) => (
                  <li key={step.id}>
                    <Link
                      href={step.way.href}
                      data-step={step.id}
                      className="flex items-start gap-3 px-4 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    >
                      <span className="num w-4 shrink-0 text-sm text-muted-foreground">{i + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{t(`job.steps.${step.id}.title` as Parameters<typeof t>[0])}</span>
                        <span className="block text-xs text-muted-foreground">
                          {t(`job.steps.${step.id}.hint` as Parameters<typeof t>[0])}
                        </span>
                      </span>
                      <ChevronRightIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ol>
            </SectionCard>
          ) : null}
        </div>

        <section aria-labelledby="questions" className="flex flex-col gap-3">
          <h2 id="questions" className="text-lg font-semibold">
            {t("questionsTitle")}
          </h2>
          <div className="grid items-start gap-4 @4xl:grid-cols-2">
            {/* A card's own heading takes about the room of two questions. */}
            {inTwoColumns(groups, ({ here }) => here.length + 2).map((column) => (
              <div key={column[0]!.group} className="flex min-w-0 flex-col gap-4">
                {column.map(({ group, here }) => (
                  <SectionCard key={group} title={t(`groups.${group}`)} titleAs="h3" contentClassName="p-0">
                    <ul className="divide-y divide-border">
                      {here.map((q) => {
                        const says = words(q.says);
                        const way = wayTo(q.go);
                        return (
                          <GuideQuestion
                            key={q.id}
                            id={q.id}
                            ask={t(`questions.${q.id}` as Parameters<typeof t>[0], says as never)}
                            numbered={!q.facts}
                            steps={Array.from({ length: q.steps }, (_, i) =>
                              t.rich(`answers.${q.id}.s${i + 1}` as Parameters<typeof t>[0], { ...says, b: onScreen } as never),
                            )}
                          >
                            {way ? (
                              <Button asChild variant="outline" size="sm">
                                <Link href={way.href}>
                                  {t("open", { page: way.page })}
                                  <ArrowRightIcon />
                                </Link>
                              </Button>
                            ) : null}
                          </GuideQuestion>
                        );
                      })}
                    </ul>
                  </SectionCard>
                ))}
              </div>
            ))}
          </div>
        </section>
      </div>
    </Page>
  );
}

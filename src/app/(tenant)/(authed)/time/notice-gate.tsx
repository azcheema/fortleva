"use client";

import { ShieldCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

import { JumpLink, moveKeyboard, Place } from "@/components/jump-link";
import { SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";

import { acknowledgeNoticeAction } from "./actions";
import { NOTICE_ID } from "./notice-id";

const toTheStart = () => moveKeyboard({ from: NOTICE_ID, to: "quick-start", show: true });

/**
 * The staff notice (SECURITY.md §9.7.5): shown until the member has read it,
 * and again whenever a new version is published — nobody tracks time or
 * clocks in before. They acknowledge it (notice, not consent), at its end, where
 * they are when they have read it. The body is markdown-light
 * from the seed or the tenant's own text: headings, bullets, bold —
 * rendered by a tiny structural renderer, never as HTML.
 */
export function NoticeGate({
  notice,
}: {
  notice: { id: string; version: number; title: string; body: string };
}) {
  const t = useTranslations("time.notice");
  const { pending, run } = useRun();
  // The keyboard goes where time is started, and that is drawn when this card goes:
  // with the answer, or a moment after it. So does the page: the button was at the
  // end of a long text.
  const answered = useRef(false);
  useEffect(
    () => () => {
      if (answered.current) toTheStart();
    },
    [],
  );

  return (
    <Place id={NOTICE_ID} name={notice.title}>
      <SectionCard title={notice.title} description={t("description")}>
        <NoticeBody body={notice.body} inColumns />
        <p className="mt-4 max-w-prose text-xs text-muted-foreground">{t("footnote", { version: notice.version })}</p>
        <Button
          type="button"
          className="mt-4"
          onClick={() =>
            void run(() => acknowledgeNoticeAction(notice.id), () => {
              answered.current = true;
              toTheStart();
            })
          }
          disabled={pending}
          data-testid="notice-acknowledge"
        >
          <ShieldCheckIcon aria-hidden="true" />
          {t("acknowledge")}
        </Button>
      </SectionCard>
    </Place>
  );
}

/** The way up to it, standing where the button of what waits for it will stand. */
export function ToNotice() {
  const t = useTranslations("time.notice");
  return (
    <Button asChild size="sm" variant="outline">
      <JumpLink to={NOTICE_ID}>{t("read")}</JumpLink>
    </Button>
  );
}

/** `## `, `- ` and `**bold**` only — the shape the seed uses. `inColumns`: beside each other where the page has room for two. */
export function NoticeBody({ body, inColumns = false }: { body: string; inColumns?: boolean }) {
  const blocks: { kind: "h" | "li" | "p"; text: string }[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("## ")) blocks.push({ kind: "h", text: line.slice(3) });
    else if (line.startsWith("- ")) blocks.push({ kind: "li", text: line.slice(2) });
    else blocks.push({ kind: "p", text: line });
  }
  const inline = (text: string): React.ReactNode[] =>
    text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") ? (
        <strong key={i}>{part.slice(2, -2)}</strong>
      ) : (
        <span key={i}>{part}</span>
      ),
    );
  const out: React.ReactNode[] = [];
  let list: React.ReactNode[] = [];
  const flush = () => {
    if (list.length) {
      out.push(
        <ul key={`ul-${out.length}`} className="my-2 list-disc space-y-1 pl-5 text-sm">
          {list}
        </ul>,
      );
      list = [];
    }
  };
  blocks.forEach((b, i) => {
    if (b.kind === "li") {
      list.push(<li key={i}>{inline(b.text)}</li>);
      return;
    }
    flush();
    if (b.kind === "h") out.push(<h3 key={i} className="mt-4 break-after-avoid text-sm font-semibold first:mt-0">{inline(b.text)}</h3>);
    else out.push(<p key={i} className="my-2 text-sm text-muted-foreground">{inline(b.text)}</p>);
  });
  flush();
  if (!inColumns) return <div className="max-w-prose">{out}</div>;
  return (
    <div className="@container">
      <div className="max-w-prose @4xl:max-w-none @4xl:columns-2 @4xl:gap-10">{out}</div>
    </div>
  );
}

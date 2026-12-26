"use client";

import { ShieldCheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { JumpLink, moveKeyboard, Place } from "@/components/jump-link";
import { SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { useRun } from "@/components/use-run";

import { acknowledgeNoticeAction } from "./actions";
import { NOTICE_ID } from "./notice-id";

/**
 * The staff notice (SECURITY.md §9.7.5): shown until the member has read it,
 * and again whenever a new version is published — nobody tracks time or
 * clocks in before. They acknowledge it (notice, not consent). The body is markdown-light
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

  return (
    <Place id={NOTICE_ID} name={notice.title}>
      <SectionCard
        title={notice.title}
        description={t("description", { version: notice.version })}
        actions={
          <Button
            type="button"
            size="sm"
            onClick={() => void run(() => acknowledgeNoticeAction(notice.id), () => moveKeyboard({ from: NOTICE_ID, to: "quick-start" }))}
            disabled={pending}
            data-testid="notice-acknowledge"
          >
            <ShieldCheckIcon aria-hidden="true" />
            {t("acknowledge")}
          </Button>
        }
      >
        <NoticeBody body={notice.body} />
        <p className="mt-4 text-xs text-muted-foreground">{t("footnote")}</p>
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

/** `## `, `- ` and `**bold**` only — the shape the seed uses. */
export function NoticeBody({ body }: { body: string }) {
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
    if (b.kind === "h") out.push(<h3 key={i} className="mt-4 text-sm font-semibold first:mt-0">{inline(b.text)}</h3>);
    else out.push(<p key={i} className="my-2 text-sm text-muted-foreground">{inline(b.text)}</p>);
  });
  flush();
  return <div className="max-w-prose">{out}</div>;
}

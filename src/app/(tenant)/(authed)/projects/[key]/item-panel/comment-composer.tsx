"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { useKeepUnsaved, useKeptText } from "@/components/kept-text";
import {
  VISIBILITY_VALUES,
  VisibilityBadge,
  VisibilityIcon,
  visibilityChipClass,
  type VisibilityValue,
} from "@/components/semantic";
import { useReach } from "@/components/use-reach";
import { cn } from "@/lib/utils";
import type { ItemSurface } from "@/lib/work-view";

import { createCommentAction, listMentionableAction } from "./actions";
import { LazyCommentEditor, refocusCommentText } from "./lazy-comment-editor";

/**
 * The two-mode composer (UI.md §5.6, slice 10). "Internal note" is the
 * default — the Comment model's, the database's and the founder's
 * (decision 2, 2026-09-12) — and "Reply to client" is a MODE of the same
 * composer, offered only on a task the client can see: the mode maps
 * 1:1 to the comment's visibility, so the toggle is a radio group whose
 * chosen option wears the read chip's own classes (`visibilityChipClass`
 * — §10.4: the write control is never less legible than the read one),
 * and a hint under the field says who will see the words BEFORE they
 * are posted, as the upload form does — wired to the field with
 * `aria-describedby`, so it is read before ⌘Enter posts. On a private
 * task there is no toggle at all — the badge says "Private to team" and
 * the hint "Follows ACME-12" — because a client reply there is what the
 * database refuses. A task made private UNDER an open composer (the
 * poll, a colleague) is handled by derivation, not by a remount: the
 * toggle disappears, the hint changes, and the mode falls back to a note
 * and STAYS one — shared again, what was written as a note does not stand
 * ready to go to the client — while the draft is never wiped (the composer
 * is keyed by the item alone, comments-section.tsx).
 *
 * @MENTIONS (slice 125, founder decision C101): `@` offers the teammates
 * who can open this task — in "Internal note" mode ONLY. In "Reply to
 * client" mode the list is off (a client never reads a teammate's name), and
 * a draft that already holds a mention is refused at post with a sentence;
 * the words stay.
 *
 * The post runs in a TRANSITION with `router.refresh()` inside it, so
 * the editor clears and the announcement speaks on the render that
 * commits the server's row (the subtask island's rule). A refusal is
 * TOLD and the words stay in the field, with focus on them — and the same
 * for a post nobody answered (`useReach`). The mode is kept between posts.
 *
 * WORDS NOT POSTED OUTLIVE THE PANEL (`useKeptText`): closed over by Escape, a
 * click outside or a link, they are in the field when the task is opened
 * again — with the mode they were written in, so an internal note never comes
 * back as a reply to the client. Words on their way are left out: put in a
 * field opened meanwhile, they would be posted twice. Refused, they are back in
 * the text they were the start of — or, when that has been rewritten, offered
 * beside it. A note comes back as a note, whatever was chosen meanwhile.
 */
type Draft = { readonly doc: unknown; readonly mode: VisibilityValue };

const HINT_ID = "comment-composer-hint";

export function CommentComposer({
  itemId,
  itemNumber,
  itemKey,
  itemVisibility,
  projectKey,
  surface,
  canMention,
  mentionNames,
}: {
  itemId: string;
  itemNumber: number;
  /** "ACME-12" — the private hint names it. */
  itemKey: string;
  itemVisibility: VisibilityValue;
  projectKey: string;
  surface: ItemSurface;
  /** `@` offers teammates — `comment:create` + `member:view` (slice 125). */
  canMention: boolean;
  /** The thread's resolved names — so a chip pasted from a posted note reads its name. */
  mentionNames: Readonly<Record<string, string | null>>;
}) {
  const t = useTranslations("projects.item.comments");
  const tRich = useTranslations("richText");
  const router = useRouter();
  const reach = useReach();
  const boxRef = useRef<HTMLDivElement>(null);
  const [isPending, startTransition] = useTransition();
  const kept = useKeptText<Draft>(`comment/${itemId}`);
  // What the field starts from: again, once older words are put back.
  const [start, setStart] = useState(() => ({ turn: kept.turn, words: kept.words }));
  const [mode, setMode] = useState<VisibilityValue>(start.words?.mode ?? "INTERNAL");
  /** What is neither posted nor on its way. */
  const [doc, setDoc] = useState<unknown>(start.words?.doc ?? null);
  if (start.turn !== kept.turn) {
    setStart({ turn: kept.turn, words: kept.words });
    setMode(kept.words?.mode ?? "INTERNAL");
    setDoc(kept.words?.doc ?? null);
  }
  const shared = itemVisibility === "CLIENT_VISIBLE";
  // A pick that is no longer offerable is given up, not remembered (see the header).
  if (!shared && mode !== "INTERNAL") setMode("INTERNAL");
  const visibility: VisibilityValue = shared ? mode : "INTERNAL";
  useKeepUnsaved(kept, doc === null ? null : { doc, mode: visibility }, null);
  // What the box stands on, for an answer that comes back later.
  const box = useRef({ turn: start.turn, mode: visibility });
  useEffect(() => {
    box.current = { turn: start.turn, mode: visibility };
  });
  const [announced, setAnnounced] = useState("");
  // Loaded once per composer, on the first `@` (the editor caches it).
  const mentions = useMemo(
    () =>
      canMention
        ? {
            enabled: visibility === "INTERNAL",
            load: async () => {
              const r = await reach(() => listMentionableAction({ itemId, itemNumber, projectKey, surface }));
              if (!r.ok) throw new Error(r.message);
              return r.value;
            },
          }
        : undefined,
    [canMention, visibility, itemId, itemNumber, projectKey, surface, reach],
  );

  const post = (words: unknown, whole: () => unknown | null): Promise<boolean> =>
    new Promise((resolve) => {
      startTransition(async () => {
        const r = await reach(() =>
          createCommentAction({ itemId, itemNumber, projectKey, surface, doc: words, visibility }),
        );
        if (!r.ok) {
          // Said here, not left to the field: the panel can be closed by now —
          // or the text another one, put back over this one.
          const now = box.current.turn === start.turn ? whole() : null;
          if (now === null) kept.aside({ doc: words, mode: visibility });
          else {
            const back = visibility === "INTERNAL" ? "INTERNAL" : box.current.mode;
            kept.keep({ doc: now, mode: back }, null);
            setMode(back);
          }
          toast.error(r.message);
          refocusCommentText(boxRef.current);
          resolve(false);
          return;
        }
        setAnnounced(t(r.value.visibility === "CLIENT_VISIBLE" ? "announce.postedVisible" : "announce.posted"));
        router.refresh();
        resolve(true);
      });
    });

  const toggle = shared ? (
    <div role="radiogroup" aria-label={t("mode.label")} className="flex flex-wrap items-center gap-1">
      {VISIBILITY_VALUES.map((v) => {
        const selected = mode === v;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={selected}
            data-testid={`comment-mode-${v}`}
            onClick={() => setMode(v)}
            className={cn(
              "inline-flex h-7 items-center gap-1 border px-2 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              selected
                ? visibilityChipClass(v)
                : "rounded-sm border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <VisibilityIcon value={v} />
            {t(`mode.${v}`)}
          </button>
        );
      })}
    </div>
  ) : (
    <VisibilityBadge value="INTERNAL" size="sm" />
  );

  return (
    <div ref={boxRef} className="flex flex-col gap-2" data-testid="comment-composer">
      {kept.offer}
      <p id={HINT_ID} className="text-xs text-muted-foreground">
        {!shared
          ? t("hint.private", { key: itemKey })
          : visibility === "CLIENT_VISIBLE"
            ? t("hint.client")
            : t("hint.internal")}
      </p>
      <LazyCommentEditor
        key={start.turn}
        initialDoc={start.words?.doc ?? null}
        // The button that put the words back is gone, and on the panel itself
        // the next letters act on the task.
        autoFocus={start.turn > 0}
        placeholder={t("placeholder")}
        ariaLabel={t("label")}
        ariaDescribedBy={HINT_ID}
        toolbarLabel={tRich("toolbar.comment")}
        submitLabel={visibility === "CLIENT_VISIBLE" ? t("postVisible") : t("post")}
        busy={isPending}
        onChange={(_, since) => setDoc(since)}
        onSubmit={post}
        footerStart={toggle}
        mentions={mentions}
        mentionNames={mentionNames}
        testId="comment-editor"
      />
      <span role="status" aria-live="polite" className="sr-only">
        {announced}
      </span>
    </div>
  );
}

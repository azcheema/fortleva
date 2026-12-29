"use client";

import { EyeIcon, LockIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { focusKeptText, useKeepUnsaved, useKeptText } from "@/components/kept-text";
import { RelativeTime } from "@/components/relative-time";
import { RichText } from "@/components/rich-text/render";
import { RowActions, VisibilityBadge, visibilityRowCue, type RowAction } from "@/components/semantic";
import { useReach } from "@/components/use-reach";
import { isStoredText } from "@/lib/rich-text/stored";
import { sameContent } from "@/lib/same-content";
import { cn } from "@/lib/utils";
import type { ItemSurface } from "@/lib/work-view";

import { deleteCommentAction, listMentionableAction, setCommentVisibilityAction, updateCommentAction } from "./actions";
import { LazyCommentEditor, refocusCommentText } from "./lazy-comment-editor";

/**
 * One posted comment (UI.md §5.4, slice 10): the author, when, its own
 * visibility chip and row cue — a comment is a class-B row, and the
 * chip is its OWN visibility, never the task's (an internal note sits
 * on a shared task wearing "Private to team") — the body (the static
 * renderer, `RichText`, run here from the one copy of the document the
 * row carries, which the in-place editor starts from too), and the
 * row's verbs in a `<RowActions>` menu (§5.12): edit in place, flip
 * visibility, delete behind the §5.9 question. Which verbs exist is
 * the SERVICE's answer, stamped on the row (`canEdit` / `canDelete` /
 * `canChangeVisibility`); this island never decides who may do what.
 *
 * Every change runs in a TRANSITION and `router.refresh()` is issued
 * inside it, so the state set after the await — the editor closing —
 * lands on exactly the render that commits the server's row (the
 * subtask island's rule): a successful edit never flashes the old
 * words between the save and the refresh. A failure is TOLD and the
 * panel is refreshed too — a comment a colleague deleted meanwhile must
 * not keep rendering with its menu — while the editor's text stays the
 * member's, with focus on it. A call nobody answered (`useReach`) is told
 * the same way and refreshes nothing: that would take the page, and the
 * text, with it. An edit the panel was closed over is open again, with its
 * words, the next time the task is (`useKeptText`); Cancel gives it up. But
 * not over a comment whose text, or whose READERS, have changed since: then the
 * card asks first, or words meant for colleagues would stand ready to be sent
 * to the client. The same for an edit that was open all the while: the save
 * says which comment it was typed over, and the server refuses any other
 * (COMMENT_CHANGED). An edit typed on while its save was on the way stays open:
 * those words were not in it. The visibility flip is never optimistic (§10.4): the chip
 * holds the canonical value until the server answers. A deletion is
 * announced by a toast, not by a live region inside the row: the row
 * unmounts on the very render that would have spoken.
 *
 * @MENTIONS (slice 125): the body renders each mention with the name the
 * section's read resolved (`mentionNames`) — this is a MEMBER surface; the
 * portal renders the same body with no names and so no mentions. A note
 * that mentions someone offers "Show to client" DISABLED, saying why — the
 * service would refuse it (COMMENT_HAS_MENTION) and so would the database.
 * Editing an internal note in place offers the `@` list; a client-visible
 * comment's editor does not.
 */
export type CommentCardData = {
  id: string;
  authorName: string | null;
  visibility: "INTERNAL" | "CLIENT_VISIBLE";
  /** ISO — a Date does not cross the client boundary as one. */
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
  canChangeVisibility: boolean;
  /** The body @mentions someone — it can never be shown to the client (slice 125). */
  hasMention: boolean;
  /** The stored document — rendered here, and the in-place editor starts from it. */
  body: unknown;
};

/** What an edit is typed over, and what "Show to client" shows: this text, for these readers. */
type Seen = Pick<CommentCardData, "visibility" | "editedAt">;
const seenIn = ({ visibility, editedAt }: Seen): Seen => ({ visibility, editedAt });
const versionOf = ({ visibility, editedAt }: Seen) => `${visibility}/${editedAt ?? ""}`;

export function CommentCard({
  comment,
  itemId,
  itemNumber,
  mentionNames,
  canMention,
  projectKey,
  surface,
  now,
}: {
  comment: CommentCardData;
  itemId: string;
  itemNumber: number;
  /** Member id → name for the mentions in the thread's bodies (the section's one read). */
  mentionNames: Readonly<Record<string, string | null>>;
  /** `@` offers teammates in the in-place editor — `comment:create` + `member:view`. */
  canMention: boolean;
  projectKey: string;
  surface: ItemSurface;
  /** The server's instant, for the relative time. */
  now: string;
}) {
  const t = useTranslations("projects.item.comments");
  const tRich = useTranslations("richText");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const reach = useReach();
  const cardRef = useRef<HTMLLIElement>(null);
  const [isPending, startTransition] = useTransition();
  const kept = useKeptText<unknown>(`comment-edit/${comment.id}`, versionOf(comment), (words) => isStoredText(words, comment.body));
  // The words the box starts from, or null: then it is the comment itself.
  const [start, setStart] = useState(() => (comment.canEdit ? kept.words : null));
  // "kept" is an edit put back, which takes no focus: nobody asked for it.
  const [editing, setEditing] = useState<"no" | "asked" | "kept">(start === null ? "no" : "kept");
  const [draft, setDraft] = useState<unknown>(start);
  // Held from when the edit began: a colleague may move the comment under it.
  const [against, setAgainst] = useState(() => seenIn(comment));
  /** The draft as it is when a save's answer comes. */
  const newest = useRef(draft);
  useEffect(() => {
    newest.current = draft;
  });
  useKeepUnsaved(kept, editing === "no" ? null : draft, versionOf(against));
  const edit = (from: unknown) => {
    setStart(from);
    setDraft(from);
    // Open already, the edit shows the comment it was begun over.
    if (editing === "no") setAgainst(seenIn(comment));
    setEditing("asked");
  };
  // The question about older words was answered with yes.
  const [answered, setAnswered] = useState(kept.turn);
  if (answered !== kept.turn) {
    setAnswered(kept.turn);
    edit(kept.words);
  }
  const close = () => {
    setDraft(null);
    setStart(null);
    setEditing("no");
  };
  // Refused over a comment that has changed: the field is gone, and the question stands there.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (asked > 0) focusKeptText(cardRef.current);
  }, [asked]);
  const [announced, setAnnounced] = useState("");
  const address = { commentId: comment.id, itemNumber, projectKey, surface };
  const who = comment.authorName ?? tCommon("unknown");

  // The edit's submit: resolved only once the action has answered, and
  // the editor closes on the refresh's own render (see the header). The
  // editor is told to KEEP the text (false) either way — on success it
  // unmounts, on failure the words are still the member's.
  const save = (doc: unknown): Promise<boolean> =>
    new Promise((resolve) => {
      startTransition(async () => {
        const r = await reach(() => updateCommentAction({ ...address, doc, seen: against }));
        if (r.ok) {
          setAnnounced(t("announce.edited"));
          const now = { ...against, editedAt: r.value.editedAt?.toISOString() ?? null };
          setAgainst(now);
          // Said here too, for a panel closed while the save was on its way.
          kept.landed(doc, versionOf(now));
          if (newest.current === null || sameContent(newest.current, doc)) close();
        } else {
          toast.error(r.message);
          if (r.code === "COMMENT_CHANGED") {
            // Not put over the comment as it is now: the card asks, as it does
            // about an edit that was left.
            kept.aside(newest.current ?? doc);
            close();
            setAsked((n) => n + 1);
          } else refocusCommentText(cardRef.current);
        }
        if (!("unreached" in r)) router.refresh();
        resolve(false);
      });
    });

  const remove = () => {
    startTransition(async () => {
      const r = await reach(() => deleteCommentAction(address));
      if (r.ok) toast.success(t("announce.deleted"));
      else toast.error(r.message);
      if (!("unreached" in r)) router.refresh();
    });
  };

  const flip = () => {
    const visibility = comment.visibility === "INTERNAL" ? "CLIENT_VISIBLE" : "INTERNAL";
    startTransition(async () => {
      const r = await reach(() => setCommentVisibilityAction({ ...address, visibility, seen: seenIn(comment) }));
      if (r.ok) {
        setAnnounced(t(r.value.visibility === "CLIENT_VISIBLE" ? "announce.madeVisible" : "announce.madePrivate"));
      } else {
        toast.error(r.message);
      }
      if (!("unreached" in r)) router.refresh();
    });
  };

  const items: RowAction[] = [];
  if (comment.canEdit) items.push({ key: "edit", label: tCommon("edit"), icon: PencilIcon, onSelect: () => edit(null) });
  if (comment.canChangeVisibility) {
    items.push(
      comment.visibility === "INTERNAL"
        ? {
            key: "visibility",
            label: t("makeVisible"),
            icon: EyeIcon,
            onSelect: flip,
            // A note naming a teammate never reaches the client (C101 (b)).
            ...(comment.hasMention ? { disabled: true, disabledReason: t("mentionBlocksVisible") } : {}),
          }
        : { key: "visibility", label: t("makePrivate"), icon: LockIcon, onSelect: flip },
    );
  }

  // The in-place editor's @ list — an internal note only, for a member
  // who may see the member list.
  const mentions = canMention
    ? {
        enabled: comment.visibility === "INTERNAL",
        load: async () => {
          const r = await reach(() => listMentionableAction({ itemId, itemNumber, projectKey, surface }));
          if (!r.ok) throw new Error(r.message);
          return r.value;
        },
      }
    : undefined;
  if (comment.canDelete) {
    items.push({
      key: "delete",
      label: tCommon("delete"),
      icon: Trash2Icon,
      tone: "danger",
      confirm: t("confirmDelete"),
      onSelect: remove,
    });
  }

  const hasMenu = items.length > 0 && editing === "no";

  return (
    <li
      ref={cardRef}
      id={`comment-${comment.id}`}
      data-testid="item-comment"
      data-comment-id={comment.id}
      data-visibility={comment.visibility}
      className={cn("-mx-2 flex flex-col gap-1 rounded-md px-2 py-2", visibilityRowCue(comment.visibility))}
    >
      {/* The menu keeps the first line's right end: what stands beside it wraps among itself (UI.md §5.12). */}
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("text-sm font-medium text-foreground", hasMenu && "flex min-h-7 items-center")}>{who}</span>
          <RelativeTime at={comment.createdAt} now={now} />
          {comment.editedAt ? <span>{t("edited")}</span> : null}
          <VisibilityBadge value={comment.visibility} size="sm" />
        </div>
        {hasMenu ? <RowActions label={tCommon("actionsFor", { name: who })} items={items} className="ms-auto" /> : null}
      </div>
      {comment.canEdit ? kept.offer : null}
      {editing !== "no" ? (
        <LazyCommentEditor
          key={kept.turn}
          initialDoc={start ?? comment.body}
          placeholder={t("placeholder")}
          ariaLabel={t("editLabel")}
          toolbarLabel={tRich("toolbar.comment")}
          submitLabel={t("update")}
          cancelLabel={tCommon("cancel")}
          busy={isPending}
          autoFocus={editing === "asked"}
          onChange={setDraft}
          onSubmit={save}
          onCancel={() => {
            if (!isPending) close();
          }}
          mentions={mentions}
          mentionNames={mentionNames}
          testId="comment-edit-editor"
        />
      ) : (
        <RichText
          doc={comment.body}
          mentions={mentionNames}
          unknownMention={tCommon("unknown")}
          data-testid="item-comment-body"
          className={cn("text-sm", isPending && "opacity-60")}
        />
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announced}
      </span>
    </li>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { FilesToSend, useFilesToSend } from "@/components/files-to-send";
import { useKeepUnsaved, useKeptText } from "@/components/kept-text";
import { Field } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useReach } from "@/components/use-reach";
import { PORTAL_COMMENT_MAX } from "@/modules/work/portal-comment-input";

import { postCommentAction, startUploadAction } from "../../actions";

/**
 * THE CLIENT'S COMMENT BOX (Phase 3 slice 75; UI.md §5.6's contact half)
 * — plain text, files (slice 153, C119 (b)), one button, and the two facts the
 * reader needs BEFORE sending: the agency will read it, and it cannot be changed
 * afterwards (a contact's comment is an INSERT the census admits and nothing more —
 * no edit, no delete — and a file is the agency's once it is sent). There is no mode toggle: a contact's comment is
 * always one the client can see (UI.md §5.6, "contact-authored comments
 * have no toggle"), and it follows its task afterwards (C37).
 *
 * THE RULES `task-done.tsx` RECORDS APPLY UNCHANGED: no toast on this
 * plane, so a refusal renders in place as `role="alert"` and the words
 * STAY in the box (an action failure must never look like a success —
 * or like a lost comment); guarded on its own `busy`, never a
 * transition's `isPending` (AGENTS.md's standing trap — the action
 * revalidates the page, and the window is seconds); a rejected action is
 * caught, or `busy` would stay true for ever.
 *
 * NOT a `<form action>`: React 19 resets such a form after every action,
 * which would empty the box on a refusal as on a yes. `onSubmit` calls
 * the action itself, and
 * the box empties only on the server's yes — when the revalidated page
 * already draws the comment above it. A result line in an sr-only
 * `status` region says so, because the new row appears silently.
 *
 * WORDS NOT SENT ARE STILL IN THE BOX when the client comes back to the
 * task (`useKeptText`), until they send them or empty it. Words on their
 * way are not — sent from there too they would be posted twice — but
 * what was written after them is. When the answer is no, they are back in
 * front of it; if the box holds other words by then, they are offered.
 *
 * FILES GO WITH THE WORDS OR WITHOUT ANY. They are taken up to the storage first,
 * and one that does not get through stops the sending: the words stay in the box
 * and the file says why. The words can go and the files not (the task was closed to
 * files in between, or one was sent already): then the words are gone from the box,
 * as sent, and a sentence says that the files are still here. A picture pasted into
 * the box is a file like the others, which is how a screenshot is sent; pasted while
 * the others are on their way, it waits for the next press, as words do.
 *
 * `⌘Enter` / `Ctrl+Enter` sends from inside the box, as the member's
 * composer does (UI.md §5.6). A handler on the textarea, not a key
 * binding: the portal has no keymap, and this key means nothing outside
 * the field.
 *
 * IT RENDERS UNDER A MEMBER SESSION TOO — `/view-as/tasks/[id]` draws it
 * inside `inert` — so everything is a prop and the action holds the
 * identity. The field's id is derived from the task, never `useId`, so
 * the byte comparison sees the same markup on both planes.
 */
export function PortalCommentComposer({ itemId }: { itemId: string }) {
  const t = useTranslations("portal.comments");
  const reach = useReach();
  const kept = useKeptText<string>(`comment/${itemId}`);
  const [text, setText] = useState(() => kept.words ?? "");
  const [answered, setAnswered] = useState(kept.turn);
  if (answered !== kept.turn) {
    setAnswered(kept.turn);
    setText(kept.words ?? "");
  }
  /** The words on their way, or null. */
  const [sending, setSending] = useState<string | null>(null);
  const busy = sending !== null;
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<"words" | "files" | null>(null);
  const files = useFilesToSend(`comment/${itemId}`, (file) => reach(() => startUploadAction(file)));
  const fieldId = `portal-comment-${itemId}`;
  const empty = text.trim().length === 0 && files.list.length === 0;
  const unsent = sending !== null && text.startsWith(sending) ? text.slice(sending.length) : text;
  useKeepUnsaved(kept, unsent.trim() === "" ? null : unsent, null);
  // The box as it stands, or stood when the client left the page.
  const box = useRef(text);
  useEffect(() => {
    box.current = text;
  });

  const submit = async () => {
    if (busy || empty) return;
    setSending(text);
    setError(null);
    setSent(null);
    // Null when one did not get through, which its own row says.
    const fileIds = await files.send();
    const r = fileIds === null ? null : await reach(() => postCommentAction(itemId, text, fileIds));
    setSending(null);
    if (r?.ok) {
      // Only what was sent goes: words typed while it was on its way stay.
      setText((now) => (now.startsWith(text) ? now.slice(text.length) : now));
      if (!r.filesSent) return setError(t("filesNotSent"));
      setSent(files.list.length > 0 ? "files" : "words");
      files.clear();
      return;
    }
    // Said here, not left to the box: the client can have left the page.
    if (box.current.startsWith(text)) kept.keep(box.current, null);
    else kept.aside(text);
    if (r === null) return;
    files.refusedAs(r.code);
    setError(r.message);
  };

  return (
    <form
      data-slot="portal-comment-composer"
      className="flex flex-col gap-2 border-t border-border pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {kept.offer}
      <Field label={t("label")} htmlFor={fieldId} hint={t("hint")}>
        <Textarea
          id={fieldId}
          rows={3}
          maxLength={PORTAL_COMMENT_MAX}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSent(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submit();
            }
          }}
          onPaste={(e) => {
            // A copied cell or web page carries a picture of itself beside its
            // words: only what has no words is meant as a file.
            if (e.clipboardData.files.length === 0 || e.clipboardData.types.includes("text/plain")) return;
            e.preventDefault();
            files.add(Array.from(e.clipboardData.files));
          }}
          placeholder={t("placeholder")}
          data-testid="portal-comment-input"
        />
      </Field>
      <FilesToSend id={`portal-comment-files-${itemId}`} files={files} label={t("files")} disabled={busy} />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" aria-disabled={busy || empty || undefined} data-testid="portal-comment-send">
          {busy ? t("sending") : t("send")}
        </Button>
        {/* Words appear in the conversation right above; files stand at the top of
            the page, so that they went is said here. */}
        <span
          role="status"
          aria-live="polite"
          className={sent === "files" ? "text-xs text-muted-foreground" : "sr-only"}
        >
          {sent === null ? null : t(sent === "files" ? "filesSent" : "sent")}
        </span>
      </div>
      {error ? (
        // `alert`, NEVER `status`: a polite region can be dropped if the
        // reader has moved on, and this plane has no toast to fall back on.
        <p role="alert" className="text-xs text-(--tone-danger-fg)" data-testid="portal-comment-error">
          {error}
        </p>
      ) : null}
    </form>
  );
}

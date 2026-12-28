"use client";

import { Extension } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import type { KeptText } from "@/components/kept-text";
import type { Unreached } from "@/components/use-reach";
import { VisibilityBadge } from "@/components/visibility-badge";
import { checklistTargetAt, nodePosition } from "@/lib/rich-text/checklist";
import { descriptionExtensions } from "@/lib/rich-text/extensions";
import { withLastLine } from "@/lib/rich-text/last-line";
import { sameContent } from "@/lib/same-content";
import { cn } from "@/lib/utils";
import type { ActionResult, DomainMessageKey } from "@/lib/server-actions";
import { MAX_TITLE_LENGTH } from "@/lib/work-view";

import { EditorToolbar, markStates, toolbarMarks, type MarkKey } from "./editor-toolbar";
import { PasteFormatting } from "./paste-formatting";
import { TableMenu } from "./table-menu";

/** The description offers the checklist; the comment does not (comment-editor.tsx). */
const DESCRIPTION_MARKS: readonly MarkKey[] = ["bold", "italic", "strike", "code", "bulletList", "orderedList", "taskList"];

/**
 * `⌘⇧O` — the focused checklist item becomes a subtask (UI.md §6, panel
 * slice 13) — lives in the EDITOR's own keymap, never in the shell
 * registry (`src/lib/keymap.ts`). Two reasons, and either one alone
 * would settle it: the registry is inert while an editable element has
 * focus, which is the only place this key can mean anything, and it
 * answers no chord but ⌘K. ProseMirror's keymap plugin runs on the
 * editor's own node and `preventDefault`s what it handles, so a
 * keystroke this takes never reaches the window dispatcher at all.
 *
 * BOTH SPELLINGS are registered. prosemirror-keymap looks the event up
 * as `Shift-Ctrl-O` — `event.key` is uppercase while Shift is held — and
 * reaches a `Mod-Shift-o` binding only through its `event.keyCode`
 * fallback, which is the path every Tiptap `Mod-Shift-…` shortcut
 * depends on and one that a layout with no ASCII keyCode does not have.
 * Registering the uppercase name too makes the direct lookup hit.
 *
 * It adds no node and no mark, so the schema the server validates
 * against stays exactly the schema the browser edits with — the rule
 * `extensions.ts` states for every client-only trimming, and the reason
 * this is declared here rather than there.
 */
const ConvertChecklistItem = Extension.create<{ onConvert: () => boolean }>({
  name: "convertChecklistItem",
  addOptions() {
    return { onConvert: () => false };
  },
  addKeyboardShortcuts() {
    return {
      "Mod-Shift-o": () => this.options.onConvert(),
      "Mod-Shift-O": () => this.options.onConvert(),
    };
  },
});

/**
 * What `⌘⇧O` does here, injected by the route (description-field.tsx) —
 * `null` where it cannot mean anything: a Subtask has no children of its
 * own, and a member without `work_item:create` may not make one.
 */
export type ChecklistConvert = {
  /** What a child of THIS item is — an Epic's are Tasks. The copy's key. */
  readonly level: "TASK" | "SUBTASK";
  /**
   * Creates the child from the line's text; answers with its human key
   * ("ACME-42") and what it was BORN with — the visibility the database
   * stored and its portal switch (slice 73): the done-sentence is said
   * from those, never from this editor's prop.
   */
  readonly run: (
    title: string,
  ) => Promise<ActionResult<{ key: string; visibility: "INTERNAL" | "CLIENT_VISIBLE"; portalEnabled: boolean }>>;
};

/**
 * The task description (ARC-19). Saves itself — on blur, 2 s after
 * typing stops, and on unmount — because a Save button on a field you
 * leave by clicking elsewhere is a field people lose work in (UI.md
 * rule 2).
 *
 * Five rules this component exists to keep:
 *  • Every render-time read of editor state goes through `useEditorState`.
 *    The React Compiler memoises on the stable `editor` reference, so a
 *    plain `editor.isActive()` in the body renders a toolbar that stops
 *    updating — and no lint rule catches it.
 *  • THE FIELD STAYS DIRTY UNTIL A SAVE IS KNOWN TO HAVE LANDED. Marking
 *    it clean when the request LEAVES is what turns a failed save into a
 *    revert: the sync effect below adopts the server's document the
 *    moment the editor is clean, so a 500 would quietly replace the
 *    member's words with the server's older ones.
 *  • Incoming props are IGNORED while the editor is focused or dirty, and
 *    a payload rendered BEFORE this editor's own last write is ignored
 *    even when it is clean (`caughtUp`) — the board's 12 s freshness poll
 *    re-renders this panel, and a description that reverts under the
 *    cursor is the "failure looks like a revert" trap in its worst form.
 *  • `isPrivate` is a REQUIRED prop, not a default. ONLY THE TEAM READS A
 *    DESCRIPTION: no page of the client's selects it, whatever the task
 *    says (`src/modules/work/portal.ts`; its forbidden columns name it).
 *    On a task that says "Client can see" that has to be said beside the
 *    writing, or somebody explains a thing to the client here and waits
 *    for an answer. Until slice 151 this field wore the client's badge.
 *    `convert` is required for the same reason — "may this task have
 *    children, and may you make one" is a fact about the item, and a
 *    default would answer it for the caller.
 *  • The whole component is keyed by item id at the call site, so a panel
 *    reused for a DIFFERENT task can never carry the old task's text into
 *    the new one.
 *
 * AND THE LAST SAVE HAS NOBODY WATCHING IT: it leaves as the panel closes. If
 * it does not go through the member is told, wherever they are by then, and
 * the text waits in this tab's memory (`kept`) for the task's next opening —
 * where it stands as unsaved, and saves itself like anything typed there. That
 * is said only to somebody who can still write there when they come back.
 */

type SaveResult = ActionResult<{ checklistTotal: number; checklistDone: number; token: string }> | Unreached;

/** Refused because the field is not theirs to write in any more — not for what the text is. */
const NOT_THEIRS: readonly unknown[] = [
  "FORBIDDEN",
  "NOT_FOUND",
  "NOT_ENTITLED",
  "FEATURE_DISABLED",
  "DISABLED_BY_TENANT",
] satisfies DomainMessageKey[];

const EMPTY = { type: "doc", content: [{ type: "paragraph" }] } as const;
const IDLE_MS = 2000;

export function DescriptionEditor({
  doc,
  token,
  isPrivate,
  editable,
  save,
  convert,
  kept,
  name,
}: {
  doc: unknown;
  token: string;
  /** Say beside the label that only the team reads this. */
  isPrivate: boolean;
  editable: boolean;
  save: (doc: unknown, baseToken: string) => Promise<SaveResult>;
  /** REQUIRED — `null` is a real value: `⌘⇧O` is not offered here. */
  convert: ChecklistConvert | null;
  /** Where the text waits when the closing save does not go through. A new `turn` puts its `words` back in the field. */
  kept: Pick<KeptText<unknown>, "words" | "turn" | "keep" | "drop">;
  /** "ACME-12" — what the sentence about that save calls the task. */
  name: string;
}) {
  const t = useTranslations("projects.item.description");
  // The toolbar's words are shared with the comment editor (`richText`).
  const tRich = useTranslations("richText");
  const [, startTransition] = useTransition();
  /** What the last closing save could not deliver — never put in a field that cannot save it. */
  const [restored] = useState(() => (editable ? kept.words : null));
  const [content] = useState(() => withLastLine(restored ?? doc) ?? EMPTY);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">(restored === null ? "idle" : "failed");
  /** What `⌘⇧O` last did, for the ear — the eye sees the line go. */
  const [converted, setConverted] = useState("");
  // Refs, not state: the token is what the NEXT save carries, and a
  // re-render must never take it backwards to the server's copy while
  // this editor owns the field.
  const tokenRef = useRef(token);
  /**
   * Dirtiness as two counters rather than a boolean. `edit` is bumped by
   * every keystroke batch; a save records the `edit` value it SENT and
   * only marks that value saved when the server confirms it. A save that
   * overlaps fresh typing therefore cannot mark the newer text clean.
   */
  const editSeqRef = useRef(restored === null ? 0 : 1);
  const savedSeqRef = useRef(0);
  /**
   * False while the server has not yet echoed this editor's own last
   * write. A refresh payload rendered before that write carries an OLDER
   * token — different from ours, and adopting it would revert the save
   * we just made.
   */
  const caughtUpRef = useRef(true);
  /**
   * What the last save carried, when nobody answered it. It may be stored, and
   * then the token here is one behind: every later save would be refused as
   * somebody else's. Sent once more before the next one, it is a yes either way
   * and brings the right token (`updateItemDescription`).
   */
  const unheardRef = useRef<unknown>(null);
  /** The save on its way, settled once it is answered: one at a time — see `commit`. */
  const inFlightRef = useRef<Promise<void> | null>(null);
  /** The panel has closed: what is left to say belongs to the closing save. */
  const closedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** One conversion in flight at a time — checked before anything else happens. */
  const convertingRef = useRef(false);
  /**
   * Whether the keystroke being handled right now is an OS auto-repeat.
   *
   * A Tiptap keyboard shortcut is handed `{ editor }` and never the
   * event, so `repeat` — the one fact that separates "pressed ⌘⇧O" from
   * "leant on ⌘⇧O" — is invisible to it. The editor view's OWN
   * `handleKeyDown` runs before every plugin keymap (`someProp` reads
   * `_props` first), so it records the fact and lets the keymap match as
   * usual. It matters here and almost nowhere else in an editor: every
   * other key repeats harmlessly, while this one creates a row in the
   * database per repeat and walks down the checklist doing it, because
   * the delete maps the caret onto the next item.
   */
  const repeatRef = useRef(false);
  /**
   * The editor is built ONCE, so the keymap extension cannot close over
   * this render's props. It calls through a ref that every commit
   * refreshes — the same arrangement `commitRef` uses.
   */
  const convertRef = useRef<() => boolean>(() => false);

  const editor = useEditor({
    // Placeholder is CLIENT-ONLY on purpose: it adds no node and no mark,
    // so the schema the server validates against (descriptionExtensions)
    // stays exactly the schema the browser edits with — and the prompt
    // itself is a translated string, which has no business in a module
    // the server imports.
    extensions: [
      ...descriptionExtensions({
        // Named in the workspace's language, and by its own text — every
        // checkbox otherwise announces the same words (the text sits in a
        // sibling element, outside the label that names the input).
        checkboxLabel: (node) => t("checkboxLabel", { text: node.textContent.trim() || t("checkboxEmpty") }),
      }),
      Placeholder.configure({ placeholder: t("placeholder") }),
      // Client-only too (slice 132): markdown and Word lists pasted as
      // formatting, and a pasted table the server could refuse made one it
      // keeps. No node, no mark.
      PasteFormatting,
      // `react-hooks/refs` reports the closure below as a ref read during
      // render, and it is right to be suspicious: that is how a component
      // renders stale values. It is not what happens here. The closure is
      // BUILT once, handed to a ProseMirror keymap, and CALLED only from a
      // keystroke — never while anything renders — which is the whole
      // reason it must be a ref: `useEditor` builds the editor once, so an
      // extension configured with this render's props would answer with
      // them forever.
      // eslint-disable-next-line react-hooks/refs
      ConvertChecklistItem.configure({ onConvert: () => convertRef.current() }),
    ],
    content,
    editable,
    // SSR: render nothing on the server rather than a mismatched tree.
    immediatelyRender: false,
    editorProps: {
      // Records auto-repeat for `handleConvert` and handles nothing:
      // returning false leaves every key to the plugin keymaps, exactly
      // as before (see `repeatRef`).
      handleKeyDown: (_view, event) => {
        repeatRef.current = event.repeat;
        return false;
      },
      attributes: {
        class: "prose-body min-h-24 px-3 py-2 focus-visible:outline-none",
        "data-testid": "description-editor",
        "aria-label": t("label"),
      },
    },
  });

  /**
   * The document as JSON the server action can actually carry.
   * ProseMirror builds every node's attributes with `Object.create(null)`
   * and `toJSON()` hands that same null-prototype object out; React's
   * serialiser cannot encode it, so `attrs` crosses the wire as an opaque
   * reference and the normaliser rejects the document as INVALID_INPUT.
   * Only nodes that HAVE attributes are affected, which is why plain
   * paragraphs saved and every heading, link, ordered list, code block
   * and checklist did not.
   */
  const payload = (): unknown => JSON.parse(JSON.stringify(editor!.getJSON()));

  const sendOne = async (json: unknown): Promise<SaveResult> => {
    unheardRef.current = json;
    const result = await save(json, tokenRef.current);
    if (!("unreached" in result)) unheardRef.current = null;
    if (result.ok) {
      tokenRef.current = result.value.token;
      caughtUpRef.current = false;
    }
    return result;
  };

  /** Send one document, and settle what a yes changes. */
  const send = async (json: unknown, seq: number): Promise<SaveResult> => {
    const unheard = unheardRef.current;
    if (unheard !== null && !sameContent(unheard, json)) {
      const first = await sendOne(unheard);
      if (!first.ok) return first;
    }
    const result = await sendOne(json);
    if (result.ok) {
      // Only the edit this save CARRIED is clean.
      savedSeqRef.current = seq;
      kept.drop();
    }
    return result;
  };

  /** So a save that completes can start the one the typing behind it needs. */
  const commitRef = useRef<() => void>(() => {});
  const commitSoon = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    // Through the ref: `commit` is a new function after every refresh of the
    // page behind the panel, and the timer must outlive that.
    timerRef.current = setTimeout(() => commitRef.current(), IDLE_MS);
  }, []);

  const commit = () => {
    if (!editor || editSeqRef.current === savedSeqRef.current) return;
    // ONE save at a time. Two overlapping saves would carry the SAME base
    // token — the field is still dirty until the first lands — so the
    // compare-and-set would refuse one of them and the member would be
    // told "someone else saved this description" about their own typing.
    // A blur two seconds into a save is the ordinary way to hit it.
    if (inFlightRef.current) return;
    const seq = editSeqRef.current;
    const json = payload();
    setStatus("saving");
    // Never in a transition: React holds every other one, the panel's closing
    // among them, until an async one is answered.
    inFlightRef.current = (async () => {
      try {
        const result = await send(json, seq);
        if (closedRef.current) return;
        if (!result.ok) {
          // The words stay on screen and the field stays DIRTY, so
          // nothing can replace them (standing trap). No retry loop: the
          // next keystroke or blur is what tries again.
          setStatus("failed");
          toast.error(result.message);
          return;
        }
        const stillTyping = editSeqRef.current !== seq;
        setStatus(stillTyping ? "idle" : "saved");
        // Whatever was typed while this was in flight never got a commit
        // of its own (the guard above turned it away), so start its one.
        if (stillTyping) commitSoon();
      } catch {
        // A rethrown server error or a dropped connection. Same rule: the
        // text is still the member's, and it is still unsaved.
        if (closedRef.current) return;
        setStatus("failed");
        toast.error(t("saveFailed"));
      } finally {
        inFlightRef.current = null;
      }
    })();
  };

  useEffect(() => {
    commitRef.current = commit;
  });

  /**
   * `⌘⇧O`: the focused checklist item becomes a subtask.
   *
   * CREATE FIRST, THEN REMOVE THE LINE — and the description keeps
   * exactly ONE writer, this editor, as it always had. A server action
   * that did both in one transaction would be a second writer of the
   * field, carrying a base token while the editor's own autosave — two
   * seconds behind every keystroke, and ⌘⇧O is pressed right after
   * typing the line — is holding the same one. One of the two would be
   * refused as stale and the member told "someone else saved this
   * description" about their own typing. So the action creates the child
   * and nothing else; the removal is an ordinary edit here, flushed at
   * once rather than left to the idle timer.
   *
   * The failure shapes follow from that order, and they are the point of
   * it. A refused create changes NOTHING — the line is where it was, and
   * the toast says so. A failed save leaves the words on screen and the
   * field dirty, which is this editor's standing contract. The one state
   * the order cannot produce is a line that vanished into a subtask that
   * does not exist.
   */
  const handleConvert = (): boolean => {
    // Not offered here — hand the key back to the browser rather than
    // swallowing it on a surface that advertises nothing.
    if (!editor || !editable || !convert) return false;
    // ONE conversion per press. A held key is one press: the delete maps
    // the caret onto the next item, so without this a leant-on ⌘⇧O would
    // walk down the checklist minting a row per line. Silent, because a
    // repeat is not a decision anybody made.
    if (repeatRef.current) return true;
    // …and one at a time. A SECOND press while a create is in flight is a
    // decision, so it is answered — under a fixed id, so leaning on the
    // key cannot stack toasts.
    if (convertingRef.current) {
      toast.info(t("convert.busy"), { id: "description-convert-busy" });
      return true;
    }
    // Whatever the last conversion said is no longer true of this one.
    // The region is never cleared otherwise, and every outcome that
    // speaks through a toast would leave the old sentence sitting in the
    // DOM for a screen reader to browse to.
    setConverted("");
    const { from, to } = editor.state.selection;
    const target = checklistTargetAt(editor.state.doc, from, to, MAX_TITLE_LENGTH);
    if (target.kind === "tooLong") {
      toast.error(t("convert.tooLong", { max: MAX_TITLE_LENGTH }));
      return true;
    }
    // The two refusals that name what the line would have BECOME — and a
    // WorkItem is a Task in the UI, never an "item" (AGENTS.md's
    // vocabulary), so they are keyed by level like every other sentence
    // here.
    if (target.kind === "complex" || target.kind === "checked") {
      toast.error(t(`convert.${target.kind}.${convert.level}`));
      return true;
    }
    if (target.kind !== "ok") {
      // `none` included: a key this panel advertises answers for itself,
      // rather than falling through to whatever the browser makes of
      // ⌘⇧O (Firefox opens its bookmark library) in the middle of a
      // sentence.
      toast.error(t(`convert.${target.kind}`));
      return true;
    }
    convertingRef.current = true;
    const { node, title } = target;
    const level = convert.level;
    startTransition(async () => {
      const r = await convert.run(title).catch(() => null);
      convertingRef.current = false;
      if (r === null) {
        toast.error(t(`convert.failed.${level}`));
        return;
      }
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      const key = r.value.key;
      // The peek can be closed while the child is being created. The
      // child exists and the line was never removed, which is the same
      // honest state as "kept" — there is simply nobody left to tell.
      if (editor.isDestroyed) return;
      // Where that line is NOW, by identity (`nodePosition`) — which
      // answers both questions the round trip opened: where it moved to,
      // and whether it is still the line that was converted.
      const at = nodePosition(editor.state.doc, node);
      if (at < 0) {
        // Edited while the child was being created. It stays, and the
        // member is TOLD — a line left behind is easy to miss, and
        // deleting a sentence they have since rewritten is worse.
        //
        // The toast and nothing else: sonner's region is a live region
        // too, so writing the same sentence to both would have a screen
        // reader say it twice. ONE live surface per outcome — the eye
        // needs this one, because nothing else on screen shows it.
        toast.info(t(`convert.kept.${level}`, { key }));
        return;
      }
      const chain = editor.chain();
      // Focus goes back to the editor only if it is still there, or if it
      // is nowhere — a member who moved on to a picker while the child
      // was being created is not pulled back (the Subtasks add row's
      // rule). The delete itself needs no focus; the selection lives in
      // the editor's state either way.
      if (editor.isFocused || document.activeElement === null || document.activeElement === document.body) {
        chain.focus();
      }
      chain
        .command(({ tr }) => {
          // ProseMirror's `deleteRange` on the transform, NOT Tiptap's
          // command of the same name: Tiptap's is a plain `tr.delete`,
          // which leaves an empty `taskList` behind when the converted
          // line was its only item. This one widens the range over any
          // parent the delete fully covers, which is the rule wanted.
          tr.deleteRange(at, at + node.nodeSize);
          return true;
        })
        .run();
      // That edit scheduled the ordinary 2 s autosave. The line is gone
      // from the screen and the subtask already exists, so the document
      // goes now instead of after a pause the member did not ask for.
      if (timerRef.current) clearTimeout(timerRef.current);
      commitRef.current();
      // ONE live surface per outcome (see the `kept` branch). Under a
      // CLIENT_VISIBLE parent the child starts visible too (§3.1), and a
      // keystroke has no field to hang the Subtasks add row's hint on —
      // so that disclosure is a TOAST, which the member sees, rather than
      // an sr-only line only a screen reader would get. Everywhere else
      // the eye already has the answer: the line went and the row
      // arrived, and the region carries the new key for the ear.
      // Said from the ANSWER (slice 73): the child is born with what the
      // panel SHOWED for this task, clamped by what the database holds, so
      // the sentence reads what was stored — and a portal that is off says
      // so rather than promising the client a view they do not have.
      if (r.value.visibility === "CLIENT_VISIBLE") {
        toast.info(
          t(r.value.portalEnabled ? `convert.doneVisible.${level}` : `convert.doneVisiblePortalOff.${level}`, { key }),
        );
      } else setConverted(t(`convert.done.${level}`, { key }));
    });
    return true;
  };

  useEffect(() => {
    convertRef.current = handleConvert;
  });

  useEffect(() => {
    if (!editor) return;
    const onUpdate = () => {
      editSeqRef.current += 1;
      setStatus("idle");
      commitSoon();
    };
    const onBlur = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      commitRef.current();
    };
    editor.on("update", onUpdate);
    editor.on("blur", onBlur);
    return () => {
      editor.off("update", onUpdate);
      editor.off("blur", onBlur);
    };
  }, [editor, commitSoon]);

  // Text the last closing save could not deliver saves itself like anything
  // typed here.
  const saveRestored = restored !== null;
  useEffect(() => {
    if (editor && saveRestored) commitSoon();
  }, [editor, saveRestored, commitSoon]);

  // "Put my text back", over a version saved since: an edit like any other, so
  // it saves itself too, and undo brings back what was here. Never by starting
  // the editor again: the new one would not know of a save on its way.
  const turnRef = useRef(kept.turn);
  useEffect(() => {
    if (!editor || turnRef.current === kept.turn) return;
    turnRef.current = kept.turn;
    if (kept.words !== null) editor.chain().setContent(kept.words as object, { emitUpdate: true }).focus("end").run();
  }, [editor, kept.turn, kept.words]);

  /**
   * Unmount is a save point, not a discard. Closing the side-peek with
   * Escape inside the 2 s window fires no blur, so without this the
   * member's last sentence is simply gone. Its own effect with an empty
   * dependency list, so the cleanup runs ONCE — hanging it off `commit`
   * would fire a save on every re-render instead.
   */
  const flushRef = useRef<() => void>(() => {});
  useEffect(() => {
    flushRef.current = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (!editor || editSeqRef.current === savedSeqRef.current) return;
      const json = payload();
      const seq = editSeqRef.current;
      const before = inFlightRef.current;
      // Closed by signing out, or by the next person's page: the request would
      // leave in their name, so nothing is sent.
      if (!kept.keep(json, tokenRef.current)) return;
      // Nor do the words wait while they are on their way: a panel opened again
      // before the answer would start from them as unsaved.
      kept.drop();
      // This component is going away, so there is no state left to settle —
      // only the request.
      inFlightRef.current = (async () => {
        // A save already on its way carries this editor's only valid base
        // token, so a second one beside it could only be refused. This one
        // waits, and is not needed if that one carried the last keystroke.
        await before;
        const result = savedSeqRef.current === seq ? null : await send(json, seq).catch(() => ({ ok: false as const, message: undefined, code: undefined }));
        inFlightRef.current = null;
        if (result === null || result.ok) return;
        // Signed out meanwhile: nothing is kept, and whoever is next is told nothing.
        if (!kept.keep(json, tokenRef.current)) return;
        const { code } = result;
        if (code === "STALE_DESCRIPTION") toast.error(t("closedStale", { key: name }));
        else {
          const said = "unreached" in result ? "closedUnheard" : NOT_THEIRS.includes(code) ? "closedRefused" : "closedUnsaved";
          toast.error(t(said, { key: name }), { description: result.message });
        }
      })();
    };
  });
  useEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      flushRef.current();
    };
  }, []);

  /**
   * Permission is a prop, and Tiptap reads `editable` only when it builds
   * the editor — so without this a member who loses `work_item:edit`
   * mid-session keeps a writable surface under a hidden toolbar. No update is
   * emitted: it would count as typing.
   */
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  // The panel re-renders on every poll tick. Take the server's document
  // ONLY when this editor has nothing of its own to lose, and only once
  // the server has caught up with this editor's own last write.
  useEffect(() => {
    if (!editor || editSeqRef.current !== savedSeqRef.current || editor.isFocused) return;
    if (token === tokenRef.current) {
      caughtUpRef.current = true;
      return;
    }
    if (!caughtUpRef.current) return; // a payload rendered before our write
    tokenRef.current = token;
    editor.commands.setContent((doc as object | null) ?? EMPTY, { emitUpdate: false });
  }, [doc, token, editor]);

  // The marks' state through ONE selector (editor-toolbar.tsx's table).
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => markStates(e, DESCRIPTION_MARKS),
  });

  return (
    <div className="flex flex-col gap-2" data-testid="description">
      <div className="flex flex-wrap items-center gap-2">
        <span className="eyebrow text-muted-foreground">{t("label")}</span>
        {isPrivate ? <VisibilityBadge visibility="INTERNAL" /> : null}
        <span
          aria-live="polite"
          className={cn("ms-auto text-xs", status === "failed" ? "text-destructive" : "text-muted-foreground")}
        >
          {status === "saving" ? t("saving") : status === "saved" ? t("saved") : status === "failed" ? t("notSaved") : null}
        </span>
      </div>

      {editable ? (
        <div className="flex flex-wrap items-center gap-1">
          <EditorToolbar
            label={tRich("toolbar.description")}
            marks={toolbarMarks(editor, DESCRIPTION_MARKS, active, (key) => tRich(`format.${key}`))}
          />
          <TableMenu editor={editor} testId="description-table-menu" />
        </div>
      ) : null}

      <div
        className={cn(
          // The same boundary and ground every other text control wears.
          // The focus ring is an OUTLINE with a negative offset, never a
          // box-shadow: the peek is an overflow-y-auto container and a
          // shadow ring is clipped by it (UI.md §9).
          "rounded-md border border-input bg-card",
          editable && "focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring",
        )}
      >
        <EditorContent editor={editor} />
      </div>

      {/* ALWAYS mounted: a status region that appears together with its
          text is never announced. It speaks what ⌘⇧O did — the eye sees
          the line go and the row arrive, the ear gets the new key. */}
      <span role="status" aria-live="polite" className="sr-only" data-testid="description-convert-status">
        {converted}
      </span>
    </div>
  );
}

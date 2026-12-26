"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  createContext,
  Fragment,
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Callout, InlineConfirm } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { KeptHold, type Offered, watchPerson } from "@/lib/kept-text";

const Owner = createContext<string | null>(null);

/**
 * WHOSE words the surfaces below it keep — the workspace and the member in the
 * app, the contact in the portal — so signing in as somebody else in the same
 * tab never shows them. Outside one, nothing is kept.
 *
 * `person` is who is signed in, whatever the workspace, and is watched for in
 * every tab (`watchPerson`); null on the portal, whose sign-out loads the next
 * page afresh and so forgets this tab's (`portal/sign-out.tsx`), and whose other
 * tabs are loaded afresh at the next link pressed in them while nobody is signed
 * in (`src/proxy.ts`). When a refresh brings another person's page, or another
 * workspace's, what was left typed on the screen belongs to the last one: the
 * children start again.
 */
export function KeptTextOwner({
  id,
  person,
  children,
}: {
  id: string | null;
  person: string | null;
  children: React.ReactNode;
}) {
  useEffect(() => (person === null ? undefined : watchPerson(person)), [person]);
  return (
    <Owner value={id}>
      <Fragment key={`${id ?? ""}/${person ?? ""}`}>{children}</Fragment>
    </Owner>
  );
}

export type KeptText<T> = {
  /** Where they wait. Moves with the name: a new row's first save gives it an id. */
  readonly slot: string | null;
  /** What the surface starts from, or null. For its first render only. */
  readonly words: T | null;
  /** Key the editor on this: an answer to `notice` starts it again. */
  readonly turn: number;
  /**
   * For a surface with a Save button, above it: that these words are last
   * time's and unsaved — or, when they were typed against an older version than
   * the one now stored, the question whether to put them back.
   */
  readonly notice: React.ReactNode;
  /** The question alone, for a surface where last time's words simply stand in the field. */
  readonly offer: React.ReactNode;
  /**
   * On every change. `base` when a save has moved it since the surface mounted.
   * False when nothing was kept: nobody is signed in here any more.
   */
  readonly keep: (words: T, base?: string | null) => boolean;
  /** Once they are sent, or given up. */
  readonly drop: () => void;
  /** Words that were sent and refused, when the surface holds others by now: they are asked about, never lost. */
  readonly aside: (words: T) => void;
  /**
   * A save of `sent` went through and made version `base` — also after the
   * surface has been left. `at` is the name of what it created, whose words the
   * rest then is.
   */
  readonly landed: (sent: T, base: string | null, at?: string) => void;
};

/**
 * THE WORDS A SURFACE WAS LEFT WITH (`src/lib/kept-text.ts`), under a name of
 * its own — `comment/<task>`. Key the surface on whatever the name names: they
 * are read when it mounts, never again.
 *
 * A surface that saves over a stored version passes that version as `base`, and
 * `isStored`, which knows its words when they are what is stored. Words typed
 * against an older version are never put over the newer without asking, and
 * wait for the answer however long the member types beside the question.
 */
export function useKeptText<T>(
  name: string,
  base: string | null = null,
  isStored: (words: T) => boolean = () => false,
): KeptText<T> {
  const owner = useContext(Owner);
  const slotOf = (what: string) => (owner === null ? null : `${owner}/${what}`);
  const slot = slotOf(name);
  const [hold] = useState(() => new KeptHold<T>());
  const [start, setStart] = useState<{ turn: number; words: T | null; offered: Offered<T> | null }>(() => ({
    turn: 0,
    ...(slot === null ? { words: null, offered: null } : hold.open(slot, base, isStored)),
  }));

  const throwAway = () => {
    hold.drop();
    setStart((s) => ({ ...s, turn: s.turn + 1, words: null }));
  };
  // The surface shows what is stored, or what has been typed over it since:
  // answering no changes nothing on it, so it does not start again.
  const decline = () => {
    if (slot === null || start.offered === null) return;
    const offered = hold.decline(slot, start.offered);
    setStart((s) => ({ ...s, offered }));
  };
  const accept = () => {
    if (slot === null || start.offered === null) return;
    const { words } = start.offered;
    const offered = hold.accept(slot, start.offered, base);
    setStart((s) => ({ turn: s.turn + 1, words, offered }));
  };

  const offer =
    start.offered !== null ? (
      <KeptTextNotice is="offered" onUse={accept} onDrop={decline} />
    ) : null;
  return {
    slot,
    words: start.words,
    turn: start.turn,
    offer,
    notice:
      offer ?? (start.words !== null ? <KeptTextNotice is="restored" onUse={null} onDrop={throwAway} /> : null),
    keep: (words, against = base) => slot !== null && hold.keep(slot, words, against),
    drop: () => {
      hold.drop();
      // …and the notice about them goes with them.
      setStart((s) => (s.words === null ? s : { ...s, words: null }));
    },
    aside: (words) => {
      if (slot === null) return;
      const offered = hold.aside(slot, words);
      setStart((s) => ({ ...s, offered }));
    },
    landed: (sent, now, at = name) => {
      if (slot === null) return;
      const offered = hold.landed(slot, sent, now, slotOf(at) ?? slot);
      setStart((s) => ({ ...s, offered }));
    },
  };
}

/**
 * An answer to the notice draws the surface again from the page as it is NOW,
 * which a refresh may have moved on since. `then` runs in that same render, for
 * the version its saves name: never one nobody here has looked at. With the
 * words thrown away the page's own is on the screen, all of it; put back, they
 * cover what is new in it, so a newer one is not taken over.
 */
export function useDrawnAgain<T>(
  { turn, words }: Pick<KeptText<T>, "turn" | "words">,
  then: (putBack: boolean) => void,
): void {
  const [drawn, setDrawn] = useState(turn);
  if (drawn === turn) return;
  setDrawn(turn);
  then(words !== null);
}

/**
 * Keep whatever is unsaved for as long as it is: `words` is all of it, or null
 * when nothing is. For a surface with a Save button, where a save, a discard
 * and an edit made while a save is on its way all come down to that one fact.
 */
export function useKeepUnsaved<T>(
  kept: Pick<KeptText<T>, "keep" | "drop">,
  words: T | null,
  base: string | null,
): void {
  const holding = useRef(false);
  useEffect(() => {
    if (words !== null) kept.keep(words, base);
    // Only what this surface kept itself: what waits here from another time is
    // still on offer, or has just been put back.
    else if (holding.current) kept.drop();
    holding.current = words !== null;
  });
}

/**
 * For a save that was refused because a newer version is stored than the one
 * it was typed over. Around the whole surface, its `useKeptText` included:
 * `again` reads the page once more, and the surface starts over from what is
 * stored NOW — in the same draw, with the words it held on offer above it,
 * because they were kept against the older version.
 *
 * FOCUS STAYS IN THE FIELD IT WAS IN, found by its id. The save says no while
 * its fields can still be typed in, and on <body> the next letters are the
 * app's own keys: C opens a new task, T stops the timer. From the button that
 * was pressed, or from nowhere, it goes to the question, which may be far above;
 * where nothing is asked, because nothing here was unsaved, to `field`.
 */
export function StartsAgain({
  field,
  children,
}: {
  /** The id of the surface's first field. */
  field: string;
  children: (again: () => void) => React.ReactNode;
}) {
  const router = useRouter();
  const [turn, setTurn] = useState(0);
  const lastRef = useRef<Element | null>(null);
  const again = () =>
    startTransition(() => {
      router.refresh();
      setTurn((n) => n + 1);
    });
  return (
    <HandsFocusOn key={turn} first={turn === 0} field={field} lastRef={lastRef}>
      {children(again)}
    </HandsFocusOn>
  );
}

/** Its clean-up runs while its fields are still in the page, the next one's start when they are gone. */
function HandsFocusOn({
  first,
  field,
  lastRef,
  children,
}: {
  first: boolean;
  field: string;
  lastRef: React.RefObject<Element | null>;
  children: React.ReactNode;
}) {
  useLayoutEffect(() => {
    const was = lastRef.current;
    const lost = !first && was !== null && (was === document.body || !was.isConnected);
    const stop = lost ? focusAgain(was.id, field) : undefined;
    return () => {
      stop?.();
      lastRef.current = document.activeElement;
    };
  }, [first, field, lastRef]);
  return children;
}

/** A rich-text field is built a few frames after its page. */
const FRAMES = 60;

/**
 * The field of that id once it is there, or else the question, or else the field
 * `otherwise`. Nothing, when focus has gone somewhere meanwhile.
 */
function focusAgain(id: string, otherwise: string): () => void {
  let frame = 0;
  const look = (left: number) => {
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const field = id === "" ? null : document.getElementById(id);
    if (field !== null) field.focus();
    else if (id !== "" && left > 0) frame = requestAnimationFrame(() => look(left - 1));
    else (questionIn(document.body) ?? document.getElementById(otherwise))?.focus();
  };
  look(FRAMES);
  return () => cancelAnimationFrame(frame);
}

const questionIn = (surface: HTMLElement): HTMLElement | null => surface.querySelector('[data-slot="kept-text"]');

/**
 * Focus on the question, after a refusal that took the field away. A member who
 * has moved on to something meanwhile is left there.
 */
export function focusKeptText(surface: HTMLElement | null): void {
  const active = document.activeElement;
  if (surface === null || (active !== null && !active.contains(surface))) return;
  questionIn(surface)?.focus();
}

function KeptTextNotice({
  is,
  onUse,
  onDrop,
}: {
  is: "offered" | "restored";
  onUse: (() => void) | null;
  onDrop: () => void;
}) {
  const t = useTranslations("common.keptText");
  // "Yes" throws away the words that stood here when it was asked. Others may
  // have taken their place since, a save refused meanwhile: the only copy.
  const askedRef = useRef(onDrop);
  // "Put my text back" goes with the question it answered.
  const wasRef = useRef(is);
  useEffect(() => {
    if (wasRef.current !== is) focusKeptText(document.body);
    wasRef.current = is;
  }, [is]);
  return (
    <Callout tone="caution" title={t(`${is}.title`)}>
      <div
        tabIndex={-1}
        data-slot="kept-text"
        data-testid="kept-text-notice"
        data-is={is}
        className="flex flex-col gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <p>{t(`${is}.body`)}</p>
        <div className="flex flex-wrap gap-2">
          {onUse ? (
            <Button type="button" variant="outline" size="sm" onClick={onUse}>
              {t("use")}
            </Button>
          ) : null}
          {/* It is the only copy, and nothing brings it back. */}
          <InlineConfirm
            label={t("drop")}
            question={t("dropQuestion")}
            onAskingChange={(asking) => {
              if (asking) askedRef.current = onDrop;
            }}
            onConfirm={() => askedRef.current()}
            variant={onUse ? "ghost" : "outline"}
            tone="danger"
          />
        </div>
      </div>
    </Callout>
  );
}

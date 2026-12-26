import { sameContent } from "./same-content";

/**
 * WORDS TYPED AND NOT YET SENT, kept for as long as the page's script lives.
 *
 * A comment, a progress update, a contract: written on purpose and sent on
 * purpose — so until slice 139 they were gone the moment the surface they were
 * typed in was closed, or left by a link. Now the surface puts them here, and
 * starts from them the next time it is opened (`useKeptText`).
 *
 * IN THE TAB'S MEMORY, AND NOWHERE ELSE. ARC-25: nothing a workspace wrote is
 * stored in the browser, so a reload, a closed tab or a crash still takes
 * them. Never written on the server, where one module serves every workspace.
 * Whose words they are is part of the slot's name (`<KeptTextOwner>`, which
 * says how the portal does the rest), and a member's sign-out, in this tab or
 * another, empties the lot (`watchPerson`).
 *
 * `base` is the version the words were typed against, where the surface saves
 * over one (a draft's `updated_at`): a newer one means they are offered back,
 * never put over it.
 */
export type KeptWords = { readonly words: unknown; readonly base: string | null };

type Entry = KeptWords & { readonly slot: string };

/** More than anyone has half-written at once; the ones left alone longest go first. */
export const KEPT_MAX = 40;

/** The newest last. One place can hold several: `KeptHold` says whose is whose. */
let kept: readonly Entry[] = [];
/** Whom the @mentions in them name: a document holds a member's id alone. */
const names = new Map<string, string>();
/** Nobody's tab: they signed out, or somebody else signed in. Nothing more is kept in it. */
let ended = false;

const forgetOne = (entry: unknown): void => {
  kept = kept.filter((k) => k !== entry);
};

/** In the place of `instead`, and as the newest. Null when nothing was kept. */
const put = (entry: Entry, instead: unknown): Entry | null => {
  if (typeof window === "undefined" || ended) return null;
  forgetOne(instead);
  kept = [...kept, entry].slice(-KEPT_MAX);
  return entry;
};

/** All that waits in one place, the newest first. */
export const waitingIn = (slot: string): readonly Entry[] => kept.filter((k) => k.slot === slot).reverse();

export function keepName(id: string, name: string): void {
  if (typeof window !== "undefined" && !ended) names.set(id, name);
}

export function keptName(id: string): string | null {
  return names.get(id) ?? null;
}

/** Words somebody has to be asked about. Handed back as they came: which ones they are is WHICH OBJECT it is. */
export type Offered<T> = { readonly words: T; readonly base: string | null };

/**
 * ONE OPEN SURFACE'S HOLD ON ITS SLOT. It writes over, and gives up, only the
 * words it put there or took up itself. Anybody else's — still on offer, or
 * refused after the surface they were typed in had closed — stay where they
 * are and are asked about, one after the other. A plain object, so the part
 * that can lose somebody's words is tested without a page.
 */
export class KeptHold<T> {
  private mine: Entry | null = null;

  /**
   * What the surface starts from, and what it has to ask about: words typed
   * against another version than the one now stored. `isStored` knows words
   * that are not unsaved at all — the answer was lost, not the save.
   */
  open(slot: string, base: string | null, isStored: (words: T) => boolean): { words: T | null; offered: Offered<T> | null } {
    for (const found of waitingIn(slot)) if (isStored(found.words as T)) forgetOne(found);
    const newest = waitingIn(slot)[0] ?? null;
    this.mine = newest?.base === base ? newest : null;
    return { words: (this.mine?.words ?? null) as T | null, offered: this.others(slot) };
  }

  /** The newest of what waits here and is not this surface's own. */
  private others(slot: string): Offered<T> | null {
    return (waitingIn(slot).find((k) => k !== this.mine) ?? null) as Offered<T> | null;
  }

  /** False when nothing was kept. */
  keep(slot: string, words: T, base: string | null): boolean {
    this.mine = put({ slot, words, base }, this.mine);
    return this.mine !== null;
  }

  /**
   * Words this surface sent, which were refused, and which it no longer shows:
   * others stand there by now. Answers what to ask about.
   */
  aside(slot: string, words: T): Offered<T> | null {
    put({ slot, words, base: null }, null);
    // Its own stay the newest: they are what it starts from the next time.
    if (this.mine !== null) this.mine = put({ ...this.mine, slot }, this.mine);
    return this.others(slot);
  }

  /** Once they are sent, or given up. */
  drop(): void {
    forgetOne(this.mine);
    this.mine = null;
  }

  /**
   * A save of `sent` went through and made version `base`. For a surface that
   * may have been left meanwhile: nothing that holds the same is then unsaved,
   * whoever put it there, and what was typed since stands against the version
   * that is now stored — in `at`, when that save gave it a place of its own.
   * Answers what is left to ask about here.
   */
  landed(slot: string, sent: T, base: string | null, at = slot): Offered<T> | null {
    for (const found of waitingIn(slot)) if (sameContent(found.words, sent)) forgetOne(found);
    this.mine = this.mine !== null && kept.includes(this.mine) ? put({ ...this.mine, slot: at, base }, this.mine) : null;
    return this.others(slot);
  }

  /**
   * "Put my text back": over what is there now. What was typed beside the
   * question is asked about in its turn, and so is anything older.
   */
  accept(slot: string, offered: Offered<T>, base: string | null): Offered<T> | null {
    this.mine = put({ slot, words: offered.words, base }, offered);
    return this.others(slot);
  }

  /** "Throw it away": the offered words and no others. Answers what to ask about next. */
  decline(slot: string, offered: Offered<T>): Offered<T> | null {
    forgetOne(offered);
    return this.others(slot);
  }
}

const CHANNEL = "fortleva.words";

const forget = (): void => {
  kept = [];
  names.clear();
};

const hears = (person: string | null, own: string): void => {
  ended = person !== own;
  if (ended) forget();
};

/**
 * ONE PERSON AT A TIME. Every tab of a browser shares its sign-in, and a tab
 * drawn for one member stands there when a colleague signs in beside it. So
 * each says whom it was drawn for, and one that hears of somebody else, or of
 * nobody, forgets what it kept.
 */
export function watchPerson(person: string): () => void {
  ended = false;
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => hears(typeof event.data === "string" ? event.data : null, person);
  channel.postMessage(person);
  return () => {
    channel.onmessage = null;
    channel.close();
  };
}

/** After signing out: here, and in the other tabs. */
export function endWords(): void {
  forget();
  ended = true;
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(null);
  channel.close();
}

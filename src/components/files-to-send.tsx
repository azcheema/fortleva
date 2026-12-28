"use client";

import { CheckIcon, FileIcon, XIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { useKeepUnsaved, useKeptText } from "@/components/kept-text";
import { FilesDropField } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { FILES_AT_ONCE, MAX_UPLOAD_BYTES } from "@/documents/allowlist";
import { truncateFileName } from "@/lib/file-field";
import { pick, shareSent, type FileToSend, type Refused } from "@/lib/files-to-send";
import { formatBytes } from "@/lib/format";
import { putFile, sha256Hex, type SignedPut } from "@/lib/send-file";

/** What the server is told of a file before a byte of it moves. */
export type FileFacts = {
  readonly name: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
};

type Ticket = { readonly ok: true; readonly value: SignedPut & { readonly id: string } } | { readonly ok: false; readonly message: string };

export type FilesHeld = {
  readonly list: readonly FileToSend[];
  /** They are on their way to the storage. */
  readonly busy: boolean;
  /** Also while others are on their way: these go with the next press. */
  readonly add: (files: readonly File[]) => void;
  /**
   * Takes them to the storage, one after the other, and answers with where they
   * wait: what the form then sends. Null when one did not get through, which is
   * said at that file, or when it was stopped: then nothing is sent at all. Never
   * throws.
   */
  readonly send: () => Promise<readonly string[] | null>;
  /** After the server's no: when they no longer wait there, the next press takes them up from the start. */
  readonly refusedAs: (code: string | undefined) => void;
  /** Once they are sent: those of the last press. One picked since stays, unless the page has been left. */
  readonly clear: () => void;
  /** Thrown away, all of them, with the words they were picked for. */
  readonly empty: () => void;
  /** For `<FilesToSend>`. */
  readonly shown: Shown;
};

type Shown = {
  /** Which one is on its way, how much of it has gone, and which others go with it. */
  readonly going: { readonly key: string; readonly share: number; readonly among: ReadonlySet<string> } | null;
  readonly failed: { readonly key: string; readonly message: string } | null;
  readonly refused: readonly Refused[];
  readonly leftOut: number;
  readonly remove: (key: string) => void;
  readonly stop: () => void;
};

const NOTHING_REFUSED = { refused: [], leftOut: 0 } as const;

/**
 * FILES PICKED AND NOT YET SENT, for a form that sends them with its words
 * (slice 153). NOTHING LEAVES THE COMPUTER UNTIL SEND IS PRESSED, because what a
 * client sends cannot be taken back: until then the list is theirs to change.
 *
 * Then each file goes up in its turn, its address asked for right before it, so
 * that none runs out while a large one ahead of it is on its way. The first that
 * does not get through stops the rest and says why; those that did are not sent up
 * again at the next press.
 *
 * `start` opens the door for one file and answers for a call nobody answered
 * (`useReach`). `name` is where the list waits when its page is left by a link: the
 * files are still there when the client comes back, as their words are
 * (`useKeptText`). Leaving stops what was on its way.
 */
export function useFilesToSend(name: string, start: (file: FileFacts) => Promise<Ticket>): FilesHeld {
  const t = useTranslations("common.files");
  const kept = useKeptText<readonly FileToSend[]>(`files/${name}`);
  const [list, setList] = useState<readonly FileToSend[]>(() => kept.words ?? []);
  const [{ refused, leftOut }, setNotTaken] = useState<Pick<Shown, "refused" | "leftOut">>(NOTHING_REFUSED);
  const [going, setGoing] = useState<Shown["going"]>(null);
  const [failed, setFailed] = useState<Shown["failed"]>(null);
  const underway = useRef<AbortController | null>(null);
  /** What the last press took along. */
  const pressed = useRef<ReadonlySet<string>>(new Set());
  const busy = going !== null;
  const none = list.length === 0;
  useKeepUnsaved(kept, none ? null : list, null);

  useEffect(() => () => underway.current?.abort(), []);

  // Thrown away while they were on their way.
  useEffect(() => {
    if (none) underway.current?.abort();
  }, [none]);

  // A reload or a closed tab ends the sending without a word: asked about first.
  useEffect(() => {
    if (!busy) return;
    const hold = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [busy]);

  /** One file's bytes to the storage: where they wait, or the sentence that says why not. */
  const take = async (item: FileToSend, stop: AbortSignal): Promise<{ id: string } | { message: string }> => {
    let sha256: string;
    try {
      sha256 = await sha256Hex(item.file);
    } catch {
      return { message: t("unreadable") };
    }
    const { file } = item;
    const door = await start({ name: file.name, contentType: file.type, sizeBytes: file.size, sha256 });
    if (!door.ok) return { message: door.message };
    const arrived = await putFile(door.value, file, {
      stop,
      onShare: (share) => setGoing((now) => now && { ...now, share }),
    });
    return arrived ? { id: door.value.id } : { message: t("notThrough") };
  };

  const takeAll = async (among: ReadonlySet<string>, stop: AbortSignal): Promise<readonly string[] | null> => {
    const ids: string[] = [];
    for (const item of list) {
      let id = item.id;
      if (id === null) {
        setGoing({ key: item.key, share: 0, among });
        const taken = await take(item, stop);
        if (stop.aborted) return null;
        if ("message" in taken) {
          setFailed({ key: item.key, message: taken.message });
          return null;
        }
        id = taken.id;
        const there = id;
        setList((now) => now.map((f) => (f.key === item.key ? { ...f, id: there } : f)));
      }
      ids.push(id);
    }
    return stop.aborted ? null : ids;
  };

  const send = async (): Promise<readonly string[] | null> => {
    if (underway.current !== null) return null;
    const stop = new AbortController();
    underway.current = stop;
    pressed.current = new Set(list.map((f) => f.key));
    setNotTaken(NOTHING_REFUSED);
    setFailed(null);
    // Only Next's own redirect comes out of there: the page is already on its way.
    const ids = await takeAll(pressed.current, stop.signal).catch(() => null);
    underway.current = null;
    setGoing(null);
    return ids;
  };

  return {
    list,
    busy,
    add: (files) => {
      if (files.length === 0) return;
      setNotTaken(pick(list, files));
      setList((now) => pick(now, files).list);
    },
    send,
    refusedAs: (code) => {
      if (code === "FILES_GONE" || code === "FILE_INCOMPLETE") setList((now) => now.map((f) => ({ ...f, id: null })));
    },
    clear: () => {
      const sent = pressed.current;
      kept.drop();
      setList((now) => now.filter((f) => !sent.has(f.key)));
    },
    empty: () => {
      setList([]);
      setNotTaken(NOTHING_REFUSED);
      setFailed(null);
    },
    shown: {
      going,
      failed,
      refused,
      leftOut,
      remove: (key) => {
        setList((now) => now.filter((f) => f.key !== key));
        setFailed((was) => (was?.key === key ? null : was));
      },
      stop: () => underway.current?.abort(),
    },
  };
}

/**
 * For a form that hears the server through `useFormAction`: its no, passed on to the
 * files. After the draw and not in it, because the list can be a parent's.
 */
export function useRefusedFiles(files: FilesHeld, answer: { readonly ok: boolean; readonly code?: string } | null): void {
  const hear = useEffectEvent(() => {
    if (answer !== null && !answer.ok) files.refusedAs(answer.code);
  });
  useEffect(() => hear(), [answer]);
}

/** For `<ActionForm before>`: the files first, then the form with their ids as `fileIds`. */
export const sendsFiles =
  (files: FilesHeld) =>
  async (formData: FormData): Promise<boolean> => {
    const ids = await files.send();
    for (const id of ids ?? []) formData.append("fileIds", id);
    return ids !== null;
  };

/**
 * THE LIST OF WHAT WILL BE SENT, and the one way to add to it: the same in a new
 * request, under a task's conversation and on the page that only sends files.
 *
 * What cannot go is named at once, above the list, with what to do instead; what
 * failed on the way says so in its own row. `label` names the field for whoever
 * hears the page; the word the eye sees is the form's (`<Field>`). How many are in
 * the list, and which one is on its way, is said to them as it changes; not as a
 * `status`, which is the form's own answer.
 *
 * THE FOCUS NEVER FALLS OFF THE PAGE: the button that takes a file out of the list
 * goes with its row, and Stop goes when the last file has. Each hands it on. The
 * form's own Send keeps it while it waits (`aria-disabled`, never `disabled`).
 */
export function FilesToSend({
  id,
  files,
  label,
  disabled = false,
}: {
  id: string;
  files: FilesHeld;
  label: string;
  /** While the form's own answer is awaited. */
  disabled?: boolean;
}) {
  const t = useTranslations("common.files");
  const tFile = useTranslations("common.file");
  const locale = useLocale();
  const { list, busy, shown } = files;
  const off = disabled || busy;
  const mb = MAX_UPLOAD_BYTES / (1024 * 1024);
  // One picked while they are on their way waits for the next press.
  const { going } = shown;
  const among = going === null ? list : list.filter((f) => going.among.has(f.key));
  const nth = Math.max(among.findIndex((f) => f.key === going?.key) + 1, 1);
  const step = t("step", { nth, total: among.length });
  const share = Math.round(shareSent(among, going) * 100);

  return (
    <div data-slot="files-to-send" className="flex flex-col gap-2">
      <FilesDropField
        id={id}
        label={label}
        hint={t("hint")}
        draggingHint={t("dropNow")}
        chooseLabel={list.length === 0 ? t("choose") : t("chooseMore")}
        disabled={off}
        onFiles={files.add}
      />
      <p aria-live="polite" className="sr-only">
        {busy ? t("onItsWay", { nth, total: among.length }) : list.length > 0 ? t("chosen", { count: list.length }) : null}
      </p>
      {shown.refused.length > 0 || shown.leftOut > 0 ? (
        <div role="alert" data-slot="files-refused" className="flex flex-col gap-1 text-xs text-(--tone-danger-fg)">
          {shown.refused.map((r, i) => (
            <p key={i}>{t(`refused.${r.why}`, { name: truncateFileName(r.name), mb })}</p>
          ))}
          {shown.leftOut > 0 ? <p>{t("leftOut", { count: shown.leftOut, max: FILES_AT_ONCE })}</p> : null}
        </div>
      ) : null}
      {list.length > 0 ? (
        <ul aria-label={t("list")} className="flex flex-col divide-y divide-border rounded-md border border-border">
          {list.map((f) => (
            <li key={f.key} data-slot="file-to-send" className="flex flex-col gap-1 px-3 py-1.5">
              <span className="flex items-center gap-2">
                <FileIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={f.file.name}>
                  {truncateFileName(f.file.name)}
                </span>
                <span className="num shrink-0 text-xs text-muted-foreground">{formatBytes(locale, f.file.size)}</span>
                {f.id !== null ? (
                  <span data-slot="file-arrived" className="flex size-6 shrink-0 items-center justify-center">
                    <CheckIcon aria-hidden="true" className="size-4 text-(--tone-success-line)" />
                    <span className="sr-only">{t("arrived")}</span>
                  </span>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={tFile("clear", { name: f.file.name })}
                  onClick={(e) => {
                    const row = e.currentTarget.closest("li");
                    const beside = row?.nextElementSibling ?? row?.previousElementSibling;
                    (beside?.querySelector("button") ?? document.getElementById(id))?.focus();
                    shown.remove(f.key);
                  }}
                  disabled={off}
                >
                  <XIcon />
                </Button>
              </span>
              {shown.failed?.key === f.key ? (
                <p role="alert" className="text-xs text-(--tone-danger-fg)">
                  {shown.failed.message}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {busy ? (
        <div data-slot="files-on-their-way" className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label={t("progress")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={share}
            aria-valuetext={step}
            className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <span className="block h-full rounded-full bg-(--tone-neutral-line)" style={{ inlineSize: `${share}%` }} />
          </div>
          <span className="num shrink-0 text-xs text-muted-foreground">{step}</span>
          <StopButton onClick={shown.stop}>{t("stop")}</StopButton>
        </div>
      ) : null}
    </div>
  );
}

/** Its clean-up runs while it is still in the page: the focus it has goes on to the form's Send. */
function StopButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const it = button.current;
    return () => {
      if (it !== null && document.activeElement === it) it.form?.querySelector<HTMLElement>('button[type="submit"]')?.focus();
    };
  }, []);
  return (
    <Button ref={button} type="button" variant="ghost" size="sm" onClick={onClick}>
      {children}
    </Button>
  );
}

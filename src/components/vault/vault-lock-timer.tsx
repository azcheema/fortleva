"use client";

import { LockIcon, LockOpenIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { useScopeKeys } from "@/components/shell/use-hotkeys";
import { whenServerAnswers, type ServerAnswer } from "@/lib/ask-server";
import { cn } from "@/lib/utils";

import { useVaultEnded, type VaultWindow } from "./use-vault-deadline";

/**
 * How long what an open vault shows outlasts its hour while the server is
 * asked, which may know better: a code given for a share link, or in another
 * tab, has moved it. By the clock, so a laptop woken later than that shows
 * nothing.
 */
const ASK_FIRST_MS = 10_000;

/** The id of a toast that names a login: it goes with the list, not when its own seconds are up. */
export const NAMES_A_LOGIN = "names-a-login";

/**
 * "Open. Locks itself at 14:32" (C52 (a)), and the lock itself: when the
 * window ends the page is read again, for the server — which is what decides —
 * to draw the door, or the new hour. With no answer this line says that the
 * vault has locked, and `<WhileVaultOpen>` takes away what only an open one may
 * show.
 *
 * The deadline is measured on the SERVER's clock (`msLeft`, computed where
 * `locksAt` was), laid on this browser's at first receipt: a browser clock
 * that runs ahead would otherwise refresh early, be told the vault is
 * still open, and refresh again in a loop. When it is checked — on mount
 * (a replayed page), at the deadline, every 15 s, and whenever the member
 * comes back — is `useVaultDeadline`'s, the one rule this and ⌘K's login
 * rows share (slice 97). The time shown is formatted by next-intl in the
 * member's zone (never the process's — AGENTS.md's hydration trap).
 *
 * WHETHER ANYBODY IS THERE IS ASKED BEFORE THE REFRESH: a laptop that has just
 * woken has no connection yet, and Next answers a page it cannot fetch by
 * sending the browser there, whose error page takes every unsent comment kept
 * in this tab with it. Any answer will do, one that has no session too: the
 * question is a member's, so a client's portal is always sent elsewhere.
 */
export function VaultLockTimer({
  locksAt,
  msLeft,
  locked,
}: VaultWindow & {
  /** The line once it has locked, in its reader's words: a client has no "vault". */
  locked: string;
}) {
  const t = useTranslations("vault.lock");
  const tFailure = useTranslations("common.failure");
  const format = useFormatter();
  const router = useRouter();
  const due = useVaultEnded({ locksAt, msLeft });
  const ended = useVaultEnded({ locksAt, msLeft }, ASK_FIRST_MS);
  // The page is from before a deploy: the door is behind a reload, which is the
  // reader's to do, and this line says so for as long as it stands.
  const [updated, setUpdated] = useState(false);

  const answered = useEffectEvent((answer: ServerAnswer) => {
    if (answer === "updated") setUpdated(true);
    else router.refresh();
  });
  useEffect(() => (due ? whenServerAnswers((answer) => answered(answer)) : undefined), [due]);

  // The field that was typed in is gone and its door has not come: the rest of
  // a password goes nowhere, never to the app's own keys, where C opens a new
  // task and shows it.
  useScopeKeys("modal", [], { exclusive: ended });
  useEffect(() => () => void toast.dismiss(NAMES_A_LOGIN), [ended]);

  const Icon = ended ? LockIcon : LockOpenIcon;
  return (
    <p
      role="status"
      // A card's header does not shrink what stands in it, and cuts it off.
      className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", updated && "max-w-64")}
      data-testid="vault-lock"
    >
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {ended
        ? `${locked}${updated ? ` ${tFailure("updated")}` : ""}`
        : t("openUntil", { time: format.dateTime(new Date(locksAt), { hour: "numeric", minute: "2-digit" }) })}
    </p>
  );
}

/**
 * WHAT ONLY AN OPEN VAULT MAY SHOW, a dialog standing open and a login half
 * typed in it included. The door takes its place as soon as the server draws
 * one; with no answer it goes by itself (`ASK_FIRST_MS`). `<VaultLockTimer>`
 * stands beside it, never in it, because that is what says why and asks.
 */
export function WhileVaultOpen({ locksAt, msLeft, children }: VaultWindow & { children: ReactNode }): ReactNode {
  return useVaultEnded({ locksAt, msLeft }, ASK_FIRST_MS) ? null : children;
}

"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

import { useReach } from "@/components/use-reach";

import { markOpenedAction } from "./actions";

/**
 * A NOTIFICATION'S LINK TO WHAT IT IS ABOUT, on `/inbox` and on Home's card:
 * to open the thing is to have read the notification (slice 142). Until then
 * the rail's number stayed up after everything it counted had been opened and
 * dealt with, until each row was ticked off by hand as well.
 *
 * THE MARK GOES OUT BESIDE THE NAVIGATION, never before it and never in a
 * transition: a pending async transition holds every navigation until it is
 * answered (AGENTS.md), and the click must open the thing at once. Next lets a
 * navigation overtake a call that is out, and reads the page it landed on
 * again when the answer says something was revalidated, which is what takes
 * the rail's number down there. A mark that fails is not said aloud: what was
 * asked for is the thing, and that opens; the row is still there, unread.
 *
 * Opened in ANOTHER tab or window (⌘/Ctrl, Shift, the middle button), this
 * page stays and has the row on it: `onStay` files it the page's own way.
 *
 * Two rows have nothing to mark: one read already, and one parked by a snooze,
 * whose promise to come back a look at the thing does not cancel. Asked at the
 * click, on the clock of that moment: a snooze can run out on an open page.
 */
export function NotificationLink({
  of,
  onStay,
  ...link
}: Omit<ComponentProps<typeof Link>, "onClick" | "onAuxClick"> & {
  of: { readonly id: string; readonly read: boolean; readonly snoozedTill: string | null };
  onStay?: () => void;
}) {
  const reach = useReach();
  const mark = () => void reach(() => markOpenedAction([of.id]));
  const stay = onStay ?? mark;
  const settled = () => of.read || (of.snoozedTill !== null && Date.parse(of.snoozedTill) > Date.now());

  return (
    <Link
      {...link}
      onClick={(e) => {
        // Alt saves the page to disk; it does not open it.
        if (e.altKey || settled()) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey) stay();
        else mark();
      }}
      onAuxClick={(e) => {
        if (e.button === 1 && !settled()) stay();
      }}
    />
  );
}

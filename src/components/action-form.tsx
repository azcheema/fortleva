"use client";

import { startTransition, useEffect, useRef, useState } from "react";

/**
 * A FORM THAT KEEPS WHAT WAS TYPED — the only `<form action>` a client
 * component may draw (ESLint refuses the raw one).
 *
 * React 19 resets a `<form action>` after EVERY action, a refusal included:
 * text fields empty, a select goes back to its first option while the state
 * that controls it still names the member's pick (so a second press posts
 * something nobody chose), and a checkbox returns to how it was first drawn.
 *
 * So the form dispatches from `onSubmit`, in a transition. When a submit's
 * default is prevented and its handler started a transition, React runs the
 * form's own action path as a no-op and queues no reset. `action` stays for a
 * press BEFORE the page's script has run: a server action is then posted by the
 * browser itself (`useFormAction`), any other function held until the script is
 * there. Only that one press keeps nothing: its page is drawn afresh.
 *
 * What a SAVED form does to its fields is the form's own business and is asked
 * for, never assumed (`saved`): `"clear"` empties it for the next one, through
 * the browser's own reset — so `onReset` is where a field held in state goes
 * back to its first value; `"keep"` leaves it alone, for a form that shows
 * what is stored.
 *
 * `before` is what has to happen between the press and the sending, for a form
 * that sends files (slice 153): their bytes go to the storage first. It is handed
 * what the form is about to send, may add to it, and answers whether to go on;
 * after a "no" nothing is sent and the form stands as it was; it says why itself.
 * The words sent are those of the press, so the caller holds its fields still
 * meanwhile, as it does while the action runs.
 */
export function ActionForm({
  action,
  answer,
  saved,
  before,
  children,
  ref,
  onSubmit,
  ...props
}: Omit<React.ComponentProps<"form">, "action"> & {
  /** The dispatch `useFormAction` returned. */
  action: (formData: FormData) => void;
  /** The state `useFormAction` returned: the last answer, or null before the first. */
  answer: { ok: boolean } | null;
  saved: "clear" | "keep";
  before?: (formData: FormData) => Promise<boolean>;
}) {
  const form = useRef<HTMLFormElement | null>(null);
  const pressedFrom = useRef<Element | null>(null);
  const preparing = useRef(false);
  /** How many times `before` said no. */
  const [heldBack, setHeldBack] = useState(0);

  useEffect(() => {
    if (!answer) return;
    if (answer.ok && saved === "clear") form.current?.reset();
  }, [answer, saved]);

  useEffect(() => {
    if (!answer && heldBack === 0) return;
    // A control that is disabled while the answer is awaited drops focus to
    // <body>, where every single-key shortcut acts. It goes back where it was,
    // unless the member has moved on; a form with a better place for it after
    // a save (the next row's first field) says so in its own effect, which
    // runs after this one.
    const from = pressedFrom.current;
    if (from instanceof HTMLElement && from.isConnected && document.activeElement === document.body) from.focus();
  }, [answer, heldBack]);

  return (
    <form
      {...props}
      ref={(el) => {
        form.current = el;
        if (typeof ref === "function") return ref(el);
        if (ref) ref.current = el;
      }}
      // Never reached once the page is alive (`preventDefault` below): it is
      // what carries a press made before that.
      // eslint-disable-next-line no-restricted-syntax -- this IS the form the rule sends you to
      action={action}
      onSubmit={(e) => {
        // A submit bubbles through React's tree, so the form of a dialog
        // opened from inside this one would otherwise post both.
        if (e.target !== e.currentTarget) return;
        onSubmit?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (preparing.current) return;
        pressedFrom.current = document.activeElement;
        const formData = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
        if (!before) return startTransition(() => action(formData));
        preparing.current = true;
        void before(formData)
          .catch(() => false)
          .then((go) => {
            preparing.current = false;
            if (go) startTransition(() => action(formData));
            else setHeldBack((n) => n + 1);
          });
      }}
    >
      {children}
    </form>
  );
}

/**
 * HALF A DATE. A date box left with a part missing, or on a day that does not
 * exist, hands over "", which is also what NO date is: saved as it reads, it
 * took the stored date away and said "Saved". A `<form>` with a button stops at
 * such a box by itself; these two are for what is saved without one.
 */
export const isHalfDate = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean =>
  el.type === "date" && el.validity.badInput;

/** Whether a date in this surface cannot be saved as it stands. The browser says why, at the box. */
export const stopsAtBadDate = (surface: HTMLElement | null): boolean =>
  surface?.querySelector<HTMLInputElement>('input[type="date"]:invalid')?.reportValidity() === false;

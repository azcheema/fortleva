/**
 * One grid, shared by the column headers (a server component) and the
 * contact rows (a client component) — so the two can never drift out of
 * alignment.
 *
 * It lives in a module of its own, with NO "use client" directive, on
 * purpose. Every export of a "use client" module is replaced by a
 * client REFERENCE when a server component imports it: interpolating
 * one into a template literal stringifies the reference stub, and the
 * class attribute ends up carrying
 * `function(){throw Error("Attempted to call CONTACT_GRID()…")}`
 * instead of the grid. The header then collapses to a single column and
 * its six labels stack on top of each other inside a 32px row — which
 * is exactly what it did.
 *
 * It carries the COLUMNS only, not `display`: the header is hidden
 * where the rows are two or three columns and the rows never are, so each consumer
 * says `grid` or `hidden @min-[59rem]:grid` for itself. A shared `grid` here
 * would have fought the header's `hidden` at equal specificity.
 *
 * SIX COLUMNS FROM A CARD OF 59REM, never from a window of so and so much
 * (slice 158): with the menu open a 768px window leaves this card 494px, and
 * six columns in it showed the first letters of a name, "+…" for a number and
 * nothing at all of the profile. 59rem is where a whole Swedish number fits its
 * track; a 1280px window has 63. Below it stands the form a phone has, which names
 * every value itself: two to a line, and three from 30rem. The card's content is the
 * container.
 */
/**
 * EMAIL GETS THE WIDEST TRACK. It is the contact's primary identifier
 * and the one value a reader actually needs to copy; on five equal
 * tracks it was clipped mid-address inside a 32px input
 * (`astrid-c25f863b@t`) with no ellipsis and no title. Portal profile
 * is demoted to hint-weight text — it is a setting, not a fact about
 * the person — and the last track stays FIXED for the
 * status chip plus the row's actions trigger. Fixed, not `auto`,
 * because the header is a separate grid: an auto track would size
 * itself from the word "Status" and the two rows would stop lining up.
 *
 * The middle tracks are sized to the LONGEST thing each must hold, in
 * either locale, plus the inline edit's own 10px inset: a full Swedish
 * mobile number ("+46 70 123 45 67"), the "PORTAL PROFILE" /
 * "PORTALPROFIL" header and its longest value ("Primary contact" /
 * "Huvudkontakt"). §9 forbids truncating a column header, and the first
 * cut of this grid truncated it to "PORTAL PROF…" while clipping the
 * phone mid-number. The slack comes out of EMAIL, which has the widest
 * track and still clears its longest address.
 */
export const CONTACT_GRID =
  "grid-cols-2 gap-x-3 gap-y-1 @min-[30rem]:grid-cols-3 @min-[59rem]:grid-cols-[minmax(0,1.1fr)_minmax(0,1.8fr)_minmax(0,0.95fr)_minmax(0,1.25fr)_minmax(0,1.15fr)_11rem]";

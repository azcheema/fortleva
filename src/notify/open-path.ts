/**
 * WHERE ONE NOTIFICATION IS OPENED FROM OUTSIDE THE APP: by a tap on a phone
 * notification (`src/push/payload.ts`) and by the link in its mail (`./templates.ts`).
 *
 * `/inbox/open/<id>` finds it again among those of whoever is signed in, marks it read
 * and leads where its row in the inbox would, so neither carries a destination that
 * somebody else's access decided. MARKED READ IS THE POINT FOR A MAIL (slice 153): a
 * second thing about the same task waits behind an unread notification without a word
 * (`emit`'s dedupe key), and to somebody who works from their mail nothing was ever
 * read.
 *
 * `elsewhere` is the mail's alone, because mail is forwarded: a colleague has no such
 * notification, and is led to the page the mail is about, which asks what they may see
 * as it does at any link.
 */
export const openNotificationPath = (notificationId: string, elsewhere?: URL): string => {
  const to = elsewhere ? `?${new URLSearchParams({ to: elsewhere.pathname + elsewhere.search + elsewhere.hash })}` : "";
  return `/inbox/open/${notificationId}${to}`;
};

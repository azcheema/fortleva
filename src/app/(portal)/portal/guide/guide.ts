import type { Says } from "@/lib/guide-words";

/**
 * THE CLIENT'S GUIDE (slice 157; founder decision C120 (d)): a small one of their
 * own, a page long. Its texts are the messages under `portal.guide`; this file
 * says what is there, and for whom.
 *
 * It quotes the screen by the message that draws it (`says`) and leaves out what
 * the reader has no way to do, as the agency's own guide does and by the same
 * test (`src/app/(tenant)/(authed)/guide/guide.test.ts`).
 */

/** What has to be open to this reader for a question to be theirs. `guide-view.tsx` asks each the way its own page does. */
export type Door = "requests" | "files" | "approve" | "invoices" | "contracts" | "sendLogins";

export type PortalQuestion = {
  readonly id: string;
  /** None = everybody. */
  readonly needs?: Door;
  /** How many steps the answer has: `portal.guide.answers.<id>.s1`, `s2`, … */
  readonly steps: number;
  /** The steps are facts and not things to do one after another: no numbers before them. */
  readonly facts?: true;
  readonly says: Says;
};

const HOME = { home: "portal.nav.home" } as const;

export const PORTAL_QUESTIONS: readonly PortalQuestion[] = [
  { id: "ask", needs: "requests", steps: 2, facts: true, says: { ...HOME, cta: "portal.requests.cta" } },
  {
    id: "write",
    needs: "requests",
    steps: 2,
    facts: true,
    says: { comments: "portal.comments.title", send: "portal.comments.send" },
  },
  { id: "files", needs: "files", steps: 1, says: { files: "portal.nav.files", cta: "portal.files.send.cta" } },
  {
    id: "approve",
    needs: "approve",
    steps: 2,
    says: {
      ...HOME,
      waiting: "portal.actionItems.title",
      approve: "portal.signoff.approve",
      changes: "portal.signoff.requestChanges",
    },
  },
  { id: "pay", needs: "invoices", steps: 1, says: { invoices: "portal.nav.invoices", how: "portal.invoices.payTitle" } },
  {
    id: "sign",
    needs: "contracts",
    steps: 3,
    says: { contracts: "portal.nav.contracts", sign: "portal.contracts.sign.confirm" },
  },
  { id: "password", needs: "sendLogins", steps: 2, facts: true, says: { ...HOME, cta: "portal.sendLogin.cta" } },
  { id: "emails", steps: 2, facts: true, says: { emails: "portal.foot.emails" } },
  { id: "who", steps: 1, says: {} },
  { id: "colleague", steps: 1, says: {} },
];

import { describe, expect, it } from "vitest";

import {
  EMAIL_LEVELS,
  NOTIFICATION_KINDS,
  emailAllowed,
  isEmailLevel,
  type NotificationKind,
} from "./catalog";

describe("notification kind catalog (§6.18; PLAN §2 tripwire)", () => {
  it("every CONTACT-audience kind is clientVisibleOnly", () => {
    for (const [kind, spec] of Object.entries(NOTIFICATION_KINDS)) {
      if (spec.audience === "CONTACT") {
        expect(spec.clientVisibleOnly, kind).toBe(true);
      }
    }
  });

  it("kind codes are entity.verb", () => {
    for (const kind of Object.keys(NOTIFICATION_KINDS)) {
      expect(kind).toMatch(/^[a-z_]+\.[a-z_]+$/);
    }
  });

  it("only INSTANT kinds carry email behaviour", () => {
    for (const [kind, spec] of Object.entries(NOTIFICATION_KINDS)) {
      if (spec.class !== "INSTANT") expect(spec.email, kind).toBeUndefined();
    }
  });

  it("every emailing kind names the weakest level that still gets it", () => {
    for (const [kind, spec] of Object.entries(NOTIFICATION_KINDS)) {
      if (!spec.email) continue;
      expect(EMAIL_LEVELS, kind).toContain(spec.email.atLevel);
      // NONE means no mail ever; a kind that could sit at NONE would
      // make the member's setting a suggestion rather than a rule.
      expect(spec.email.atLevel, kind).not.toBe("NONE");
    }
  });

  it("NONE is silent for every kind, ALL is loud for every emailing kind", () => {
    for (const kind of Object.keys(NOTIFICATION_KINDS) as NotificationKind[]) {
      expect(emailAllowed("NONE", kind), kind).toBe(false);
      expect(emailAllowed("ALL", kind), kind).toBe(Boolean(NOTIFICATION_KINDS[kind].email));
    }
  });

  it("the levels are a ladder: a kind allowed at a quiet level is allowed at every louder one", () => {
    for (const kind of Object.keys(NOTIFICATION_KINDS) as NotificationKind[]) {
      const allowed = EMAIL_LEVELS.map((l) => emailAllowed(l, kind));
      // Once true, never false again as the level gets louder.
      const firstTrue = allowed.indexOf(true);
      if (firstTrue === -1) continue;
      expect(allowed.slice(firstTrue).every(Boolean), kind).toBe(true);
    }
  });

  it("MENTIONS mails a mention and nothing else 2W sends", () => {
    expect(emailAllowed("MENTIONS", "comment.mentioned")).toBe(true);
    expect(emailAllowed("MENTIONS", "work_item.assigned")).toBe(false);
    expect(emailAllowed("PARTICIPATING", "work_item.assigned")).toBe(true);
  });

  it("isEmailLevel refuses anything the enum does not hold", () => {
    for (const l of EMAIL_LEVELS) expect(isEmailLevel(l)).toBe(true);
    for (const bad of ["", "all", "SOME", null, undefined]) expect(isEmailLevel(bad)).toBe(false);
  });

  /**
   * THE INSTANT SET IS A CLOSED LIST BECAUSE INSTANT MEANS MAIL.
   * `plan §3.5` pinned it at two for 2W ("assignment + mention are the
   * ONLY instant email kinds; everything else coalesces until Phase 5
   * digests"), and that sentence is about 2W rather than about the
   * product for ever — so this assertion is the place each later
   * addition has to be argued, which is the whole reason it is written
   * as an equality and not as a subset.
   *
   * `work_item.request_received` is the third, added with the portal
   * request intake (Phase 3 slice 6a). It earns INSTANT on the one
   * ground that separates the two classes: a request is the only thing
   * a CLIENT can put on the agency's board, and an agency that learns
   * about it in Friday's digest has a client who was ignored all week.
   * A coalesced kind would have been the safer-looking choice and the
   * wrong one.
   *
   * `work_item.completed_by_contact` is the fourth (Phase 3 slice 6c)
   * and its argument is the mirror of the third's. A task assigned to a
   * CONTACT is work the agency has handed out and is BLOCKED on; the
   * tick is the moment it comes back. Learning about it in a digest
   * means having paid for the round trip and then sitting on the
   * answer. The two client-caused kinds are therefore both INSTANT, and
   * that is the line this list draws: a fact only the CLIENT can
   * produce reaches a person, everything the agency does to its own
   * board waits for the digest.
   *
   * `work_item.client_commented` is the fifth client-caused kind (Phase
   * 3 slice 75, founder decision C43): a client who writes to the agency
   * is waiting on an answer. A MEMBER's comment stays coalesced.
   *
   * `contact.logins_alarm` (Phase 3V slice 99, C67) is the one INSTANT kind
   * that does NOT mail through this catalogue, and the exception is argued
   * where it is declared: its mail is a security notice the vault enqueues
   * itself, whatever the owner's level, so the kind is the inbox row only
   * — INSTANT because an alarm must not wait for a digest. The next test
   * pins that it never mails through `emailAllowed`, at any level.
   */
  it("the instant set is assignment, mention, the nine client-caused kinds, the three renewal reminders, the door's alarm, the update reminder, a scheduled update that did not go out and Fortnox's stop — and nothing else", () => {
    const instant = Object.entries(NOTIFICATION_KINDS)
      .filter(([, s]) => s.class === "INSTANT")
      .map(([k]) => k)
      .sort();
    expect(instant).toEqual([
      // A client's sign-off decision (Phase 3): the agency asked and is
      // waiting on the answer, the same argument as the tick's.
      "approval.decided",
      "comment.mentioned",
      // Someone kept failing at a client's logins page (Phase 3V slice 99,
      // C67): inbox only — its mail is the vault's own security notice.
      "contact.logins_alarm",
      // A client signed or declined a contract (Phase 4 slice 112b2, C85
      // (a)): the sender asked for the signature and is waiting on it.
      "contract.declined",
      "contract.signed",
      // A client said they do not have a login the agency asked for (Phase
      // 3V slice 98, C66 (c)): the team was waiting on it and must now find
      // it another way — the hand-over's argument, the other way round.
      "credential.ask_declined",
      // A client handed a login over through the portal (Phase 3V slice 96,
      // C64 (c)): they are waiting for the agency to use it — the request's
      // argument.
      "credential.submitted",
      // The renewal reminders (Phase 3V slice 89, C53/C55/C56): a date does
      // not wait for a digest, and 60 days' notice is the point.
      "expiration.agreement_ending",
      "expiration.asset_due",
      // A signed contract's end (Phase 4 slice 112c2, C86 (c)): like an agreement's.
      "expiration.contract_ending",
      "expiration.logins_expiring",
      // A client sent files without a word (slice 153, C119 (b)): the comment's argument.
      "file.client_sent",
      // Fortnox stopped taking the workspace's entries, and the Monday
      // reminders while it lasts (Phase 4 slice 114c, C89 (e), C90 (a)):
      // books quietly falling behind are the risk — never a digest's.
      "integration.fortnox_still_stopped",
      "integration.fortnox_stopped",
      // A project's progress update is due or late (Phase 5 slice 102,
      // C70): the receiver's own job on a day — a digest is a day late.
      "project_update.due",
      // A scheduled update that did not go out (slice 135, C112 (d)): the
      // scheduler's own post, to see the next time they look — inbox only.
      "project_update.schedule_failed",
      "work_item.assigned",
      "work_item.client_commented",
      "work_item.completed_by_contact",
      "work_item.request_received",
    ]);
  });

  /**
   * C112 (d) chose an inbox note: the kind names no email, so it is never
   * mailed (or pushed) on its own — only COUNTED in the member's opt-in
   * summary email, as every unread kind is (`SUMMARY_LINES`).
   */
  it("a scheduled update that did not go out is never mailed on its own", () => {
    expect(NOTIFICATION_KINDS["project_update.schedule_failed"].email).toBeUndefined();
    expect(emailAllowed("ALL", "project_update.schedule_failed")).toBe(false);
  });

  /** An update reminder is the receiver's own job, not a mention (slice 102). */
  it("an update reminder mails at PARTICIPATING, never at MENTIONS", () => {
    expect(emailAllowed("MENTIONS", "project_update.due")).toBe(false);
    expect(emailAllowed("PARTICIPATING", "project_update.due")).toBe(true);
  });

  /** A client's signature or refusal is the sender's own ask answered, not a mention (slice 112b2). */
  it("a contract signed or declined mails at PARTICIPATING, never at MENTIONS — a MEMBER kind with no client-visibility claim", () => {
    for (const kind of ["contract.signed", "contract.declined"] as const) {
      expect(emailAllowed("MENTIONS", kind)).toBe(false);
      expect(emailAllowed("PARTICIPATING", kind)).toBe(true);
      expect(NOTIFICATION_KINDS[kind].audience).toBe("MEMBER");
      expect(NOTIFICATION_KINDS[kind].clientVisibleOnly).toBeUndefined();
    }
  });

  /** The door's alarm mails as the vault's security notice, never as a kind (slice 99). */
  it("the door's alarm never mails through the catalogue, at any level", () => {
    for (const level of EMAIL_LEVELS) expect(emailAllowed(level, "contact.logins_alarm")).toBe(false);
  });

  /** A client's comment names nobody either (mentions are not built — C44). */
  it("a client's comment mails at PARTICIPATING, never at MENTIONS — and a member's never mails", () => {
    expect(emailAllowed("MENTIONS", "work_item.client_commented")).toBe(false);
    expect(emailAllowed("PARTICIPATING", "work_item.client_commented")).toBe(true);
    expect(emailAllowed("ALL", "work_item.commented")).toBe(false);
  });

  /** Contact-CAUSED, member-ADDRESSED, like the request and the tick. */
  it("a client's comment is a MEMBER kind and carries no client-visibility claim", () => {
    const spec = NOTIFICATION_KINDS["work_item.client_commented"];
    expect(spec.audience).toBe("MEMBER");
    expect(spec.clientVisibleOnly).toBeUndefined();
  });

  /**
   * MENTIONS is the quietest level that still mails, and it must stay
   * the level for a kind that NAMES you. A request names nobody, so a
   * member who has turned email down to "only when I am mentioned" must
   * not get one — the same rule assignment already follows.
   */
  it("a client request mails at PARTICIPATING, never at MENTIONS", () => {
    expect(emailAllowed("MENTIONS", "work_item.request_received")).toBe(false);
    expect(emailAllowed("PARTICIPATING", "work_item.request_received")).toBe(true);
  });

  /** The same rule, for the other kind a client can cause: a tick names nobody. */
  it("a client's completion tick mails at PARTICIPATING, never at MENTIONS", () => {
    expect(emailAllowed("MENTIONS", "work_item.completed_by_contact")).toBe(false);
    expect(emailAllowed("PARTICIPATING", "work_item.completed_by_contact")).toBe(true);
  });

  /**
   * The audience field names who RECEIVES, not who caused it. A request
   * is contact-CAUSED and member-ADDRESSED, which is the first kind in
   * the catalog where the two differ — so the `clientVisibleOnly`
   * tripwire (required on every CONTACT-audience kind) must not be set
   * on it, and its absence has to be a test rather than a comment.
   */
  it("a client request is a MEMBER kind and carries no client-visibility claim", () => {
    const spec = NOTIFICATION_KINDS["work_item.request_received"];
    expect(spec.audience).toBe("MEMBER");
    expect(spec.clientVisibleOnly).toBeUndefined();
  });

  /** And the second one, for the same reason — contact-CAUSED, member-ADDRESSED. */
  it("a client's completion tick is a MEMBER kind and carries no client-visibility claim", () => {
    const spec = NOTIFICATION_KINDS["work_item.completed_by_contact"];
    expect(spec.audience).toBe("MEMBER");
    expect(spec.clientVisibleOnly).toBeUndefined();
  });
});

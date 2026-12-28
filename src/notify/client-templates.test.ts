import { describe, expect, it } from "vitest";

import { CONTACT_DIGEST_MAIL } from "./client-digest";
import { clientMailSubject, isClientTemplate, renderClientEmail, type ClientTemplateKey } from "./client-templates";
import { CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL } from "./contract-mail-keys";
import { DOOR_ALARM_CONTACT_MAIL, DOOR_ALARM_MEMBER_MAIL } from "./door-alarm-mail-keys";
import { LOGIN_ASK_MAIL } from "./login-ask-mail-key";
import { REPORT_PUBLISHED_MAIL } from "./report-mail";
import { SEALED_CONTACT_MAIL, SEALED_MEMBER_MAIL } from "./sealed-mail-keys";
import { isEmailTemplate, mailSubject } from "./templates";

/**
 * WHAT A CLIENT'S PERSON IS MAILED (slice 151; founder decision C119 (a)): in
 * both languages, from the agency by name, a link and no data (ARC-09), and
 * never a word about Fortleva, which they have never heard of. An id that is
 * not one never reaches an address.
 */
const LETTERS = [LOGIN_ASK_MAIL, SEALED_CONTACT_MAIL, DOOR_ALARM_CONTACT_MAIL, CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL] as const;
const ID = "0192f3a4-5b6c-7d8e-9f01-23456789abce";
const lastLine = (text: string) => text.split("\n").at(-1) ?? "";
const pathOf = (text: string) => {
  const { pathname, search } = new URL(lastLine(text));
  return pathname + search;
};

describe("a letter to a client's person", () => {
  it("names the agency, and neither Fortleva nor 'your agency', in either language", () => {
    for (const key of LETTERS) {
      const [en, sv] = [renderClientEmail(key, "en", "Naxdor", {}), renderClientEmail(key, "sv", "Naxdor", {})];
      expect(en.subject, key).not.toBe(sv.subject);
      for (const { subject, text } of [en, sv]) {
        expect(`${subject} ${text}`, key).toContain("Naxdor");
        expect(`${subject} ${text}`, key).not.toMatch(/fortleva|your agency|(?:din|er) byrå/i);
      }
      // Any other language reads English.
      expect(renderClientEmail(key, "de", "Naxdor", {})).toEqual(en);
    }
  });

  it("ends in its one link, under what it is for", () => {
    for (const key of LETTERS) {
      const lines = renderClientEmail(key, "en", "Naxdor", { askId: ID, contractId: ID }).text.split("\n");
      expect(lines.filter((l) => l.includes("://")), key).toEqual([lines.at(-1)]);
      expect(lines.at(-2), key).toMatch(/^[A-Z].*:$/);
    }
  });

  it("opens the page it is about, and an id only where it is one", () => {
    const open = (key: (typeof LETTERS)[number], params: Record<string, unknown>) => pathOf(renderClientEmail(key, "sv", "Naxdor", params).text);
    expect(open(LOGIN_ASK_MAIL, { askId: ID })).toBe(`/portal/send-login?ask=${ID}`);
    expect(open(LOGIN_ASK_MAIL, { askId: "../../login" })).toBe("/portal");
    expect(open(SEALED_CONTACT_MAIL, {})).toBe("/portal/logins");
    // A reset there signs every other session out.
    expect(open(DOOR_ALARM_CONTACT_MAIL, { clientId: ID })).toBe("/portal/reset-password");
    for (const key of [CONTRACT_SENT_MAIL, CONTRACT_SIGNED_MAIL]) {
      expect(open(key, { contractId: ID })).toBe(`/portal/contracts/${ID}`);
      expect(open(key, { contractId: "../x" })).toBe("/portal");
    }
  });

  it("carries nothing else it was handed", () => {
    for (const key of LETTERS) {
      const { subject, text } = renderClientEmail(key, "en", "Naxdor", { clientId: ID, title: "a stray param" });
      expect(subject + text, key).not.toMatch(new RegExp(`stray|${ID}`));
    }
  });

  it('"Was this you?" says so when their access is paused, with the same subject and link', () => {
    for (const locale of ["en", "sv"]) {
      const [open, paused] = [{}, { paused: "1" }].map((params) => renderClientEmail(DOOR_ALARM_CONTACT_MAIL, locale, "Naxdor", params));
      expect(paused!.subject).toBe(open!.subject);
      expect(lastLine(paused!.text)).toBe(lastLine(open!.text));
      expect(paused!.text).not.toBe(open!.text);
      expect(paused!.text).toContain("Naxdor");
      // What it is for says when: it brings them nothing before.
      expect(paused!.text).toContain(locale === "sv" ? "\n\nNär den är öppen igen, " : "\n\nOnce it is open again, ");
    }
    // Nobody else's mail has such words.
    expect(renderClientEmail(CONTRACT_SENT_MAIL, "en", "Naxdor", { paused: "1" })).toEqual(renderClientEmail(CONTRACT_SENT_MAIL, "en", "Naxdor", {}));
  });
});

describe("whose mail a kind is", () => {
  it("a client's person's kinds are known, and the team's are not theirs", () => {
    for (const key of [...LETTERS, CONTACT_DIGEST_MAIL, REPORT_PUBLISHED_MAIL]) {
      expect(isClientTemplate(key), key).toBe(true);
      expect(isEmailTemplate(key), key).toBe(true);
    }
    for (const key of [DOOR_ALARM_MEMBER_MAIL, ...Object.values(SEALED_MEMBER_MAIL), "work_item.assigned", "constructor", ""]) {
      expect(isClientTemplate(key), key).toBe(false);
    }
  });

  it("what one was about is its subject, with the agency's name where the subject has it", () => {
    for (const key of LETTERS) expect(mailSubject(key, "sv", "Naxdor")).toBe(renderClientEmail(key, "sv", "Naxdor", {}).subject);
    const about = (key: ClientTemplateKey, locale: string) => clientMailSubject(key, locale, "Naxdor");
    expect(about(CONTACT_DIGEST_MAIL, "en")).toBe("Naxdor: your weekly summary");
    expect(about(CONTACT_DIGEST_MAIL, "sv")).toBe("Naxdor: din veckosammanfattning");
    // Its month is read as it goes, so here there is none to say.
    expect(about(REPORT_PUBLISHED_MAIL, "en")).toBe("A new report from Naxdor");
    expect(about(REPORT_PUBLISHED_MAIL, "sv")).toBe("En ny rapport från Naxdor");
  });
});

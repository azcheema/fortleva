import { describe, expect, it } from "vitest";

import { nextByItself } from "@/lib/asked-by-us";

import { NOTIFICATION_KINDS, type NotificationKind } from "./catalog";
import { DOOR_ALARM_MEMBER_MAIL } from "./door-alarm-mail-keys";
import { isEmailTemplate, mailSubject, renderEmail } from "./templates";

/**
 * THE DOOR'S ALARM MAIL TO THE OWNERS (Phase 3V slice 99; founder decision C67
 * (c)): in both languages, a link and no data (ARC-09), and it leads to the
 * client's Contacts tab, where that person's access is paused. An id that is
 * not a uuid never reaches a path. The person's own is `client-templates.test.ts`.
 */
describe("the door's alarm mail", () => {
  const CLIENT = "0192f3a4-5b6c-7d8e-9f01-23456789abcd";
  const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

  it("is a known template", () => {
    expect(isEmailTemplate(DOOR_ALARM_MEMBER_MAIL)).toBe(true);
  });

  it("the owners' opens the client's Contacts tab, in either language", () => {
    for (const locale of ["en", "sv"]) {
      const mail = renderEmail(DOOR_ALARM_MEMBER_MAIL, locale, { clientId: CLIENT });
      expect(mail.subject.length).toBeGreaterThan(0);
      expect(new URL(lastLine(mail.text)).pathname).toBe(`/clients/${CLIENT}/contacts`);
    }
  });

  it("…and falls back to the clients list when the id is not a uuid", () => {
    const mail = renderEmail(DOOR_ALARM_MEMBER_MAIL, "en", { clientId: "../../admin" });
    expect(new URL(lastLine(mail.text)).pathname).toBe("/clients");
  });

  it("names nothing: the client's id stands in the link and nowhere else, paused or not", () => {
    const owners = renderEmail(DOOR_ALARM_MEMBER_MAIL, "en", { clientId: CLIENT });
    expect(owners.text.split(CLIENT)).toHaveLength(2);
    expect(lastLine(owners.text)).toContain(CLIENT);
    expect(renderEmail(DOOR_ALARM_MEMBER_MAIL, "en", { clientId: CLIENT, paused: "1" })).toEqual(owners);
  });
});

/**
 * A CONTRACT'S MAILS TO WHOEVER SENT IT (Phase 4 slice 112b2; founder decision
 * C85 (a)): they open it on its page, in both languages, a link and no data
 * (ARC-09), and an id that is not a uuid never reaches a path. The signer's two
 * are `client-templates.test.ts`.
 */
describe("a contract's mails", () => {
  const CONTRACT = "0192f3a4-5b6c-7d8e-9f01-23456789abce";
  const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

  it("the sender's open the contract's page", () => {
    for (const key of ["contract.signed", "contract.declined"] as const) {
      expect(new URL(lastLine(renderEmail(key, "en", { contractId: CONTRACT }).text)).pathname).toBe(`/contracts/${CONTRACT}`);
      expect(new URL(lastLine(renderEmail(key, "sv", { contractId: "nope" }).text)).pathname).toBe("/contracts");
    }
  });
});

/**
 * FORTNOX STOPPED, STILL STOPPED, WORKS AGAIN (Phase 4 slice 114c; C89 (e),
 * C90): the owners' mails open the Bookkeeping page, which says which entry
 * and why — the mail names nothing (S8, ARC-09), in either language.
 */
describe("the Fortnox stop's mails", () => {
  const lastLine = (text: string) => text.trim().split("\n").at(-1) ?? "";

  it("open the Bookkeeping page and carry nothing but the link", () => {
    for (const key of ["integration.fortnox_stopped", "integration.fortnox_still_stopped", "integration.fortnox_restored"] as const) {
      expect(isEmailTemplate(key), key).toBe(true);
      for (const locale of ["en", "sv"]) {
        const mail = renderEmail(key, locale, { ignored: "a stray param never reaches the mail" });
        expect(new URL(lastLine(mail.text)).pathname, `${key} ${locale}`).toBe("/invoices/bookkeeping");
        expect(mail.text).not.toContain("stray");
      }
    }
    // The first notice and the reminder read differently, in both languages.
    expect(renderEmail("integration.fortnox_stopped", "en", null).subject).not.toBe(renderEmail("integration.fortnox_still_stopped", "en", null).subject);
    expect(renderEmail("integration.fortnox_stopped", "sv", null).subject).not.toBe(renderEmail("integration.fortnox_still_stopped", "sv", null).subject);
  });
});

/**
 * THE MAIL OF ONE NOTIFICATION OPENS THAT ONE (slice 153): read from the mail, it is read
 * in the inbox too, or the next thing about the same task would never be told.
 */
describe("a notification's own mail", () => {
  const NOTE = "0192f3a4-5b6c-7d8e-9f01-23456789abcf";
  const OTHER = "0192f3a4-5b6c-7d8e-9f01-23456789abd0";
  const TASK = { projectKey: "ACME", itemNumber: "12" };
  const linkOf = (text: string) => {
    const url = new URL(text.trim().split("\n").at(-1) ?? "");
    return url.pathname + url.search;
  };

  it("leads to the notification, in either language, and names the page for whoever it is forwarded to", () => {
    for (const locale of ["en", "sv"]) {
      const link = linkOf(renderEmail("work_item.client_commented", locale, TASK, [NOTE]).text);
      expect(link.split("?")[0]).toBe(`/inbox/open/${NOTE}`);
      expect(new URLSearchParams(link.split("?")[1]).get("to")).toBe("/projects/ACME/backlog?item=ACME-12");
    }
  });

  it("names the very thing on that page, where the mail is about one of many", () => {
    const params = { link: "asset", clientId: OTHER, assetId: NOTE };
    const link = linkOf(renderEmail("expiration.asset_due", "en", params, [NOTE]).text);
    expect(new URLSearchParams(link.split("?")[1]).get("to")).toBe(`/clients/${OTHER}/assets#asset-${NOTE}`);
  });

  it("and every page one of them names is spelt so that whoever has no such notification is brought there", () => {
    const all = { ...TASK, clientId: OTHER, contractId: OTHER, requestId: OTHER, invoiceId: OTHER, assetId: NOTE };
    const known = [all, { ...all, itemNumber: undefined }, { ...all, projectKey: undefined, itemNumber: undefined }, {}];
    for (const kind of Object.keys(NOTIFICATION_KINDS) as NotificationKind[]) {
      for (const params of known.flatMap((some) => ["asset", "agreements", "renewals", undefined].map((link) => ({ ...some, link })))) {
        const { searchParams } = new URL(linkOf(renderEmail(kind, "en", params, [NOTE]).text), "http://here.invalid");
        const page = searchParams.get("to");
        expect([kind, nextByItself(page, "/not-there")]).toEqual([kind, page]);
      }
    }
  });

  it("without one, or about several, it leads to the page itself", () => {
    for (const ids of [[], [NOTE, OTHER]]) {
      expect(linkOf(renderEmail("work_item.client_commented", "en", TASK, ids).text)).toBe("/projects/ACME/backlog?item=ACME-12");
    }
  });

  it("a mail no notification stands behind keeps its own page, whatever it was made from", () => {
    const params = { clientId: NOTE };
    expect(linkOf(renderEmail(DOOR_ALARM_MEMBER_MAIL, "en", params, [OTHER]).text)).toBe(`/clients/${NOTE}/contacts`);
  });
});

/**
 * MAIL THAT WAS GIVEN UP (slice 146): Settings says what such a mail was about
 * in its own subject's words, and the owners' notice leads to that list.
 */
describe("mail that was given up", () => {
  it("what a mail was about is its subject, in the reader's language and not the mail's", () => {
    const about = (locale: string) => mailSubject("contract.signed", locale, "Naxdor");
    for (const locale of ["en", "sv"]) expect(about(locale)).toBe(renderEmail("contract.signed", locale, null).subject);
    expect(about("sv")).not.toBe(about("en"));
  });

  it("a kind this build does not know has none, and is nobody's prototype", () => {
    for (const key of ["contract.unheard_of", "constructor", ""]) expect(mailSubject(key, "en", "Naxdor")).toBeNull();
  });

  it("the notice opens the list in Settings", () => {
    const { text } = renderEmail("mail.given_up", "en", null);
    const link = new URL(text.trim().split("\n").at(-1) ?? "");
    expect(link.pathname + link.hash).toBe("/settings/preferences#unsent");
  });
});

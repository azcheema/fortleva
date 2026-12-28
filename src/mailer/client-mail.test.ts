import { describe, expect, it, vi } from "vitest";

import { appUrl, mailFrom } from "@/config";

import { clientMail, firstName, sendToClient, type FromAgency } from "./client-mail";
import { setTransport } from "./index";
import { fromHeader, senderName } from "./sender";

// Only `send()` asks it, about blocked addresses.
vi.mock("@/db", () => ({ isAddressSuppressed: async () => false }));

/**
 * A MAIL TO A CLIENT'S PERSON IS FROM THE AGENCY (slice 151; founder decision
 * C119 (a)). Its name is the workspace's own to choose, so nothing in it may
 * become part of the header, of the page, or something to press.
 */
const from = (over: Partial<FromAgency> = {}): FromAgency => ({ agency: "Naxdor", locale: "en", person: "Anna Berg", ...over });
const ours = new URL("/portal/reports", appUrl).toString();
const letter = (text: string) => ({ to: "anna@kund.example", subject: "Hello", text });
const decoded = (header: string) =>
  [...header.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g)].map(([, word]) => Buffer.from(word!, "base64").toString()).join("");

describe("the sender", () => {
  it("is the agency, before our own address; without a name it is us", () => {
    expect(fromHeader("Naxdor")).toBe(`"Naxdor" <${mailFrom.address}>`);
    for (const nobody of [undefined, "", "  ", "\u200b\u202e", '"<>@"']) expect(fromHeader(nobody)).toBe(mailFrom.header);
  });

  it("carries no line break, no second address and nothing invisible, whatever the workspace calls itself", () => {
    for (const name of [
      "Naxdor\r\nBcc: everybody@elsewhere.example",
      'Naxdor" <ceo@bank.example>, "x',
      "Naxdor <ceo@bank.example>",
      "Nax\\dor\u0000\u202edor",
      "Åsa\nBcc: everybody@elsewhere.example",
    ]) {
      const header = fromHeader(name);
      expect(header, name).not.toMatch(/[\r\n\0\u202e]/);
      // Our address and no other: one pair of angle brackets, at the end.
      expect(header.match(/[<>]/g), name).toEqual(["<", ">"]);
      expect(header.endsWith(` <${mailFrom.address}>`), name).toBe(true);
      expect(header.match(/"/g)?.length ?? 0, name).toBeLessThanOrEqual(2);
      const said = header.slice(0, -` <${mailFrom.address}>`.length);
      expect(`${said} ${decoded(header)}`, name).not.toContain("@");
    }
  });

  it("says the letters a header has no signs for, in words no longer than one may be", () => {
    const long = "Örebro Bygg & Måleri i Närke, Värmland och Åmål Aktiebolag (publ) och så vidare";
    for (const name of ["Göteborgs Byrå", "株式会社日本語", "👩‍💻 Webb", long]) {
      const header = fromHeader(name);
      expect(header, name).toMatch(/^[\x20-\x7e]+$/);
      for (const word of header.split(" ").slice(0, -1)) expect(word.length, name).toBeLessThanOrEqual(75);
      expect(decoded(header), name).toBe(senderName(name));
    }
    // What a mail program would read as letters already written so is written so itself.
    expect(decoded(fromHeader("=?UTF-8?B?QmFuaw==?="))).toBe("=?UTF-8?B?QmFuaw==?=");
    expect([...senderName(long)].length).toBeLessThanOrEqual(64);
    expect(long.startsWith(senderName(long))).toBe(true);
  });
});

describe("what to call somebody", () => {
  it("is the first word of their name", () => {
    for (const [recorded, name] of [["Anna Berg", "Anna"], ["  Åsa  ", "Åsa"], ["Anna-Karin Ek", "Anna-Karin"], ["D’Arcy Holm", "D’Arcy"], ["李 小龙", null], ["محمد علي", "محمد"]] as const) {
      expect(firstName(recorded), recorded).toBe(name);
    }
  });

  it("is nothing where that is a title, an initial, or no name", () => {
    for (const recorded of ["", " ", "Dr. Berg", "dr Berg", "Fru Berg", "A Berg", "A. Berg", "info@kund.example", "Bygg&Co", "1234", "<b>Anna</b>", "x".repeat(41)]) {
      expect(firstName(recorded), recorded).toBeNull();
    }
  });
});

describe("the letter", () => {
  it("greets, says the words, and names Fortleva once, at the end", () => {
    const mail = clientMail(from(), letter("Naxdor has answered you."));
    expect(mail.fromName).toBe("Naxdor");
    expect(mail.text).toBe("Hi Anna,\n\nNaxdor has answered you.\n\n-- \nSent with Fortleva");
    const sv = clientMail(from({ locale: "sv" }), letter("Naxdor har svarat."));
    expect(sv.text).toBe("Hej Anna,\n\nNaxdor har svarat.\n\n-- \nSkickat med Fortleva");
    for (const html of [mail.html!, sv.html!]) expect(html.match(/Fortleva/g)).toHaveLength(1);
    expect(sv.html).toContain('<html lang="sv">');
  });

  it("greets nobody by a name it does not have, and a mailbox that is nobody's not at all", () => {
    expect(clientMail(from({ person: "Dr. Berg" }), letter("Hello.")).text).toMatch(/^Hi,\n\nHello\./);
    expect(clientMail(from({ person: null }), letter("Here is your invoice.")).text).toMatch(/^Here is your invoice\./);
  });

  it("keeps whatever else the letter carries", () => {
    const mail = clientMail(from(), { ...letter("Hello."), replyTo: "hej@naxdor.example", listUnsubscribe: "https://x.example/u" });
    expect(mail).toMatchObject({ to: "anna@kund.example", subject: "Hello", replyTo: "hej@naxdor.example", listUnsubscribe: "https://x.example/u" });
  });

  it("makes our own address something to press, with the words above it or beside it", () => {
    const { html } = clientMail(from(), letter(`Read it.\n\nOpen the report:\n${ours}\n\nYou get these on Mondays.\nStop these emails: ${ours}?stop`));
    const links = [...html!.matchAll(/<a href="([^"]+)"( style="[^"]+")?>([^<]+)<\/a>/g)].map(([, href, style, words]) => [href, style !== undefined, words]);
    // The first is the button; the rest are links.
    expect(links).toEqual([
      [ours, true, "Open the report"],
      [`${ours}?stop`, false, "Stop these emails"],
    ]);
    expect(html).not.toContain("Open the report:");
  });

  it("makes nothing somebody typed into something to press, or into the page", () => {
    const evil = `Naxdor</p><script>alert(1)</script>\nhttps://evil.example/x\nPay here: https://evil.example/pay\n${appUrl.origin}.evil.example/x\nhttps://${appUrl.host}@evil.example/x`;
    const { html } = clientMail(from({ agency: 'A<img src=x onerror="x">&', person: "<b>Anna</b>" }), letter(evil));
    expect(html).not.toMatch(/<(?:script|img|b)\b/);
    expect(html).not.toContain("<a ");
    expect(html).toContain("&#60;script&#62;");
  });

  it("presses one address outside Fortleva where the caller names it, and only that one", () => {
    const pay = "https://buy.stripe.com/abc?x=1&y=2";
    const { html } = clientMail(from({ person: null, alsoLink: pay }), letter(`Pay online:\n${pay}\n\nOr: https://buy.stripe.com/other`));
    expect([...html!.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href)).toEqual(["https://buy.stripe.com/abc?x=1&#38;y=2"]);
  });

  it("presses an address as a browser would read it, so that nothing in one ends the link early", () => {
    const pay = "https://buy.stripe.com/köp?a=b'c";
    const { html } = clientMail(from({ alsoLink: pay }), letter(`Pay online:\n${pay}`));
    expect([...html!.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href)).toEqual(["https://buy.stripe.com/k%C3%B6p?a=b%27c"]);
  });

  it("leaves as the agency's, by the one way out", async () => {
    const gone: Record<string, unknown>[] = [];
    const ours = setTransport(async (msg) => void gone.push(msg));
    try {
      expect(await sendToClient(from(), letter("Hello."))).toBe("sent");
    } finally {
      setTransport(ours);
    }
    const { fromName, ...written } = clientMail(from(), letter("Hello."));
    expect(gone).toEqual([{ ...written, from: `"${fromName}" <${mailFrom.address}>` }]);
  });

  it("fetches nothing, so that opening it tells nobody", () => {
    const { html } = clientMail(from(), letter(`Read it.\n\nOpen:\n${ours}`));
    expect(html).not.toMatch(/src=|url\(|@import|<link/i);
  });
});

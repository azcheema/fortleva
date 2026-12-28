import { describe, expect, it } from "vitest";

import {
  CLIENT_NEWS_COUNTS,
  CLIENT_NEWS_MAIL,
  clientNewsKey,
  clientNewsSubject,
  isNewsHour,
  newsIsDue,
  nextNewsHour,
  renderClientNews,
  summaryStillComes,
  type ClientNewsCounts,
} from "./client-news";
import { CLIENT_DIGEST_HOUR, CLIENT_DIGEST_WEEKDAY } from "./client-digest";
import { periodDueNow } from "./digest";

/**
 * THE MAIL OF THE SAME DAY, its pure half (slice 152; founder decision C119
 * (c)): when one may go, when what the agency did has settled, and what it says.
 */

const ZONE = "Europe/Stockholm";
/** 28 December 2026 is a Monday; Stockholm is an hour ahead of UTC then. */
const monday = (time: string): Date => new Date(`2026-12-28T${time}:00Z`);
const tuesday = (time: string): Date => new Date(`2026-12-29T${time}:00Z`);
const LINKS = { portal: "https://app.example/portal", unsubscribe: "https://app.example/portal/unsubscribe/T" };
const NONE = Object.fromEntries(CLIENT_NEWS_COUNTS.map((k) => [k, 0])) as ClientNewsCounts;
const say = (locale: string, counts: Partial<ClientNewsCounts>) => renderClientNews(locale, { ...NONE, ...counts }, "Naxdor", LINKS);

describe("isNewsHour", () => {
  it("is 07:00 to 21:00 on the workspace's clock, whoever gets the Monday summary", () => {
    for (const summaryToday of [true, false]) {
      expect(isNewsHour(tuesday("05:59"), ZONE, summaryToday)).toBe(false);
      expect(isNewsHour(tuesday("06:00"), ZONE, summaryToday)).toBe(true);
      expect(isNewsHour(tuesday("19:59"), ZONE, summaryToday)).toBe(true);
      expect(isNewsHour(tuesday("20:00"), ZONE, summaryToday)).toBe(false);
    }
  });

  it("waits until 11:00 on a Monday for whoever may still get the week's summary, which is made between 8 and 11, and for nobody else", () => {
    expect(isNewsHour(monday("09:59"), ZONE, true)).toBe(false);
    expect(isNewsHour(monday("10:00"), ZONE, true)).toBe(true);
    expect(isNewsHour(monday("06:00"), ZONE, false)).toBe(true);
    // The hour at which the first may go is the one from which no summary is made any more.
    for (let minute = 0; minute < 24 * 60; minute += 5) {
      const at = new Date(monday("00:00").getTime() + minute * 60_000);
      const made = periodDueNow(at, ZONE, "WEEKLY", CLIENT_DIGEST_HOUR, CLIENT_DIGEST_WEEKDAY) !== null;
      expect(made && isNewsHour(at, ZONE, true), at.toISOString()).toBe(false);
    }
  });

  it("goes by the workspace's own day and hour, not the server's", () => {
    // 01:00 on Monday in London is 17:00 on Sunday in Los Angeles.
    expect(isNewsHour(monday("01:00"), "Europe/London", true)).toBe(false);
    expect(isNewsHour(monday("01:00"), "America/Los_Angeles", true)).toBe(true);
    // 23:30 on Sunday in London is half past eight on Monday in Tokyo.
    expect(isNewsHour(new Date("2026-12-27T23:30:00Z"), "Asia/Tokyo", true)).toBe(false);
    expect(isNewsHour(new Date("2026-12-27T23:30:00Z"), "Asia/Tokyo", false)).toBe(true);
  });
});

describe("summaryStillComes", () => {
  const now = monday("08:50");

  it("is no for whoever gets none, and for whoever has had today's", () => {
    expect(summaryStillComes(false, undefined, now, ZONE)).toBe(false);
    expect(summaryStillComes(true, monday("07:07"), now, ZONE)).toBe(false);
  });

  it("is yes while there is none, or only last week's", () => {
    expect(summaryStillComes(true, undefined, now, ZONE)).toBe(true);
    expect(summaryStillComes(true, new Date("2026-12-21T07:07:00Z"), now, ZONE)).toBe(true);
  });

  it("goes by the workspace's day", () => {
    // Half past midnight on Tuesday in Tokyo, half past four on Monday in Stockholm; made at 08:07 on the Monday of each.
    const late = monday("15:30");
    expect(summaryStillComes(true, new Date("2026-12-27T23:07:00Z"), late, "Asia/Tokyo")).toBe(true);
    expect(summaryStillComes(true, monday("07:07"), late, ZONE)).toBe(false);
  });
});

describe("nextNewsHour, for a mail that has to wait", () => {
  const next = (at: Date, summaryComes: boolean): string => nextNewsHour(at, ZONE, summaryComes).toISOString();

  it("is later the same morning, or tomorrow's, and on a Monday after the summary", () => {
    expect(next(tuesday("04:59"), true)).toBe(tuesday("06:00").toISOString());
    expect(next(tuesday("20:00"), true)).toBe("2026-12-30T06:00:00.000Z");
    expect(next(monday("07:30"), true)).toBe(monday("10:00").toISOString());
    const sunday = new Date("2026-12-27T21:30:00Z");
    expect(next(sunday, true)).toBe(monday("10:00").toISOString());
    expect(next(sunday, false)).toBe(monday("06:00").toISOString());
  });

  it("is an hour it may go at, and the first one, all through a week in which the clock changes", () => {
    for (const zone of [ZONE, "America/Los_Angeles", "Asia/Tokyo"]) {
      for (let hours = 0; hours < 7 * 24; hours += 3) {
        const now = new Date(Date.parse("2027-03-25T00:30:00Z") + hours * 3_600_000);
        for (const summaryComes of [true, false]) {
          if (isNewsHour(now, zone, summaryComes)) continue;
          const at = nextNewsHour(now, zone, summaryComes);
          const said = `${zone} ${now.toISOString()} ${summaryComes}`;
          expect(at.getTime(), said).toBeGreaterThan(now.getTime());
          expect(isNewsHour(at, zone, summaryComes), said).toBe(true);
          expect(isNewsHour(new Date(at.getTime() - 60_000), zone, summaryComes), said).toBe(false);
        }
      }
    }
  });
});

describe("newsIsDue", () => {
  const now = tuesday("12:00");
  const ago = (minutes: number): Date => new Date(now.getTime() - minutes * 60_000);

  it("is not while there is nothing", () => {
    expect(newsIsDue([], now)).toBe(false);
  });

  it("is half an hour after the last thing, however many came before it", () => {
    expect(newsIsDue([ago(29)], now)).toBe(false);
    expect(newsIsDue([ago(30)], now)).toBe(true);
    expect(newsIsDue([ago(70), ago(50), ago(29)], now)).toBe(false);
    expect(newsIsDue([ago(70), ago(50), ago(30)], now)).toBe(true);
  });

  it("is two hours after the first at the latest, while the agency goes on", () => {
    expect(newsIsDue([ago(119), ago(1)], now)).toBe(false);
    expect(newsIsDue([ago(120), ago(1)], now)).toBe(true);
  });
});

describe("renderClientNews", () => {
  it("is null when there is nothing left to say", () => {
    expect(say("en", {})).toBeNull();
    expect(say("sv", {})).toBeNull();
  });

  it("says what the agency did in one sentence, and how much of it waits for the reader (C119 (a))", () => {
    const mail = say("en", { replies: 1, approvals: 1 })!;
    expect(mail.subject).toBe("Naxdor: 2 things are waiting for you");
    expect(mail.text).toBe(
      [
        "Naxdor has written to you about a task and asks you to approve something.",
        `Open the portal:\n${LINKS.portal}`,
        `You get this email when Naxdor has put something new in your client portal.\nStop these emails: ${LINKS.unsubscribe}`,
      ].join("\n\n"),
    );
  });

  it("counts in the subject only what waits, when something does", () => {
    expect(say("en", { tasks: 1, files: 4, updates: 1 })!.subject).toBe("Naxdor: 1 thing is waiting for you");
    expect(say("en", { files: 1 })!.subject).toBe("Naxdor: 1 new thing for you");
    expect(say("en", { files: 2, updates: 1, answered: 1 })!.subject).toBe("Naxdor: 4 new things for you");
  });

  it("writes Swedish for a Swedish reader", () => {
    const mail = say("sv", { replies: 2, tasks: 1, files: 3 })!;
    expect(mail.subject).toBe("Naxdor: 3 saker väntar på dig");
    expect(mail.text).toContain("Naxdor har skrivit till dig om 2 uppgifter, har gett dig en sak att göra och har lagt 3 filer i din portal.");
    expect(mail.text).toContain(`Öppna kundportalen:\n${LINKS.portal}`);
    expect(mail.text).toContain(`Sluta få de här mejlen: ${LINKS.unsubscribe}`);
    expect(say("sv", { approvals: 1 })!.subject).toBe("Naxdor: en sak väntar på dig");
    expect(say("sv", { finished: 1 })!.subject).toBe("Naxdor: en nyhet till dig");
  });

  it("has a phrase in both languages for one and for several of each", () => {
    for (const key of CLIENT_NEWS_COUNTS) {
      for (const locale of ["en", "sv"]) {
        const one = say(locale, { [key]: 1 })!;
        const some = say(locale, { [key]: 4 })!;
        for (const mail of [one, some]) expect(mail.subject + mail.text, `${locale} ${key}`).not.toMatch(/#|undefined/);
        expect(some.text).toContain("4");
        expect(one.text.split("\n")[0]).not.toBe(some.text.split("\n")[0]);
      }
    }
  });
});

describe("the row it leaves", () => {
  it("has a kind of its own, one key per person and moment, and a subject that names nothing", () => {
    expect(CLIENT_NEWS_MAIL).toBe("portal.news");
    expect(clientNewsKey("c1", tuesday("12:00"))).toBe("news:contact:c1:2026-12-29T12:00:00.000Z");
    expect(clientNewsSubject("en", "Naxdor")).toBe("Naxdor: news in your client portal");
    expect(clientNewsSubject("sv", "Naxdor")).toBe("Naxdor: nytt i din kundportal");
  });
});

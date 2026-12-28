import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

import { clientSummaryLinkKey } from "@/config";

import {
  CLIENT_DIGEST_COUNTS,
  CONTACT_DIGEST_MAIL,
  clientDigestHasNews,
  contactDigestKey,
  readClientDigestCounts,
  renderContactDigest,
} from "./client-digest";
import { clientMailToken, readClientMailToken } from "./client-mail-token";
import { CLIENT_MAILS } from "./client-mails";

/**
 * THE CLIENTS' WEEKLY SUMMARY EMAIL, its pure half (Phase 5 slice 101;
 * founder decision C69): what one says, and the link that stops it.
 */

const LINKS = { portal: "https://app.example/portal", unsubscribe: "https://app.example/portal/unsubscribe/T" };
const NONE = {
  updates: 0,
  reports: 0,
  replies: 0,
  answered: 0,
  finished: 0,
  files: 0,
  signoffs: 0,
  contracts: 0,
  tasks: 0,
  logins: 0,
};

describe("readClientDigestCounts", () => {
  it("keeps only known keys with positive whole numbers", () => {
    expect(
      readClientDigestCounts({ updates: 2, replies: -1, files: 1.5, signoffs: "3", tasks: 1, logins: 0, other: 9 }),
    ).toEqual({ ...NONE, updates: 2, tasks: 1 });
  });

  it("answers all zeros for anything that is not an object", () => {
    for (const raw of [null, undefined, 3, "x", [1, 2]]) expect(readClientDigestCounts(raw)).toEqual(NONE);
  });
});

describe("clientDigestHasNews", () => {
  it("is false with nothing new and nothing waiting", () => {
    expect(clientDigestHasNews(NONE)).toBe(false);
  });

  it("is true for something WAITING alone (C69 (c))", () => {
    expect(clientDigestHasNews({ ...NONE, signoffs: 1 })).toBe(true);
    expect(clientDigestHasNews({ ...NONE, logins: 1 })).toBe(true);
    expect(clientDigestHasNews({ ...NONE, contracts: 1 })).toBe(true);
  });
});

describe("renderContactDigest", () => {
  it("is null when there is nothing to say", () => {
    expect(renderContactDigest("en", NONE, "Naxdor", LINKS)).toBeNull();
    expect(renderContactDigest("sv", { junk: 4 }, "Naxdor", LINKS)).toBeNull();
  });

  it("says what is new and what is waiting, each under its own heading, with both links", () => {
    const mail = renderContactDigest("en", { updates: 1, replies: 3, signoffs: 2 }, "Naxdor", LINKS)!;
    expect(mail.subject).toBe("Naxdor: your weekly summary");
    expect(mail.text).toContain("New since your last summary:\n- 1 new update\n- 3 tasks with a new reply");
    expect(mail.text).toContain("Waiting for you:\n- 2 things to approve");
    expect(mail.text).toContain(`Open the portal:\n${LINKS.portal}`);
    expect(mail.text).toContain(`the client portal of Naxdor.\nStop these emails: ${LINKS.unsubscribe}`);
  });

  it("leaves out a heading with nothing under it", () => {
    const waitingOnly = renderContactDigest("en", { tasks: 1 }, "Naxdor", LINKS)!;
    expect(waitingOnly.text).not.toContain("New since your last summary");
    expect(waitingOnly.text).toContain("- 1 task to do");
    // A contract waiting for the reader's signature (slice 112b2, C85 (d)).
    expect(renderContactDigest("en", { contracts: 2 }, "Naxdor", LINKS)!.text).toContain("Waiting for you:\n- 2 contracts to sign");
    const newOnly = renderContactDigest("en", { files: 2 }, "Naxdor", LINKS)!;
    expect(newOnly.text).not.toContain("Waiting for you");
  });

  it("counts published reports as NEW, right after the updates (slice 115, C91 (c))", () => {
    const mail = renderContactDigest("en", { updates: 1, reports: 2, files: 1 }, "Naxdor", LINKS)!;
    expect(mail.text).toContain(
      "New since your last summary:\n- 1 new update\n- 2 new reports\n- 1 file shared with you or changed",
    );
    expect(mail.text).not.toContain("Waiting for you");
    expect(renderContactDigest("sv", { reports: 1 }, "Naxdor", LINKS)!.text).toContain("- 1 ny rapport");
  });

  it("counts a request the agency answered, and one it finished, as NEW (slice 152)", () => {
    const mail = renderContactDigest("en", { replies: 1, answered: 1, finished: 2 }, "Naxdor", LINKS)!;
    expect(mail.text).toContain(
      "New since your last summary:\n- 1 task with a new reply\n- 1 request answered\n- 2 things your company asked for are done",
    );
    expect(mail.text).not.toContain("Waiting for you");
    expect(renderContactDigest("sv", { answered: 2, finished: 1 }, "Naxdor", LINKS)!.text).toContain(
      "- 2 förfrågningar har fått svar\n- 1 sak som ni bett om är klar",
    );
  });

  it("writes Swedish for a Swedish reader", () => {
    const mail = renderContactDigest("sv", { updates: 2, logins: 1 }, "Naxdor", LINKS)!;
    expect(mail.subject).toBe("Naxdor: din veckosammanfattning");
    expect(mail.text).toContain("- 2 nya uppdateringar");
    expect(mail.text).toContain("Väntar på dig:\n- 1 inloggning att skicka");
  });

  it("has a line in both languages for every count", () => {
    for (const key of CLIENT_DIGEST_COUNTS) {
      for (const locale of ["en", "sv"]) {
        for (const n of [1, 4]) {
          const mail = renderContactDigest(locale, { [key]: n }, "Naxdor", LINKS)!;
          expect(mail, `${locale} ${key} ${n}`).not.toBeNull();
          expect(mail.text).toContain(n === 1 ? "1" : "4");
        }
      }
    }
  });
});

describe("contactDigestKey", () => {
  it("is one per person per ISO week, and cannot collide with a member's", () => {
    expect(contactDigestKey("c1", "2026-W41")).toBe("digest:contact:c1:2026-W41");
    expect(CONTACT_DIGEST_MAIL).toBe("digest.contact");
  });
});

describe("the token of the link that stops a mail", () => {
  const tenantId = "0199b1a2-0000-7000-8000-000000000001";
  const contactId = "0199b1a2-0000-7000-8000-000000000002";

  it("round-trips to the same two ids, and to the mail it came with", () => {
    for (const mail of CLIENT_MAILS) {
      expect(readClientMailToken(clientMailToken(mail, tenantId, contactId))).toEqual({ mail, tenantId, contactId });
    }
  });

  it("is the same token every time (stateless: old mails' links keep working), and never the other mail's", () => {
    expect(clientMailToken("summary", tenantId, contactId)).toBe(clientMailToken("summary", tenantId, contactId));
    expect(clientMailToken("news", tenantId, contactId)).not.toBe(clientMailToken("summary", tenantId, contactId));
    // The text the summary's is made over has been the same since slice 101.
    const mac = createHmac("sha256", clientSummaryLinkKey).update(`client-summary:v1:${tenantId}:${contactId}`).digest("base64url");
    expect(clientMailToken("summary", tenantId, contactId)).toBe(`${tenantId}.${contactId}.${mac}`);
  });

  it("refuses a token whose ids were swapped or edited", () => {
    const token = clientMailToken("summary", tenantId, contactId);
    const mac = token.slice(74);
    expect(readClientMailToken(`${contactId}.${tenantId}.${mac}`)).toBeNull();
    const other = "0199b1a2-0000-7000-8000-000000000003";
    expect(readClientMailToken(`${tenantId}.${other}.${mac}`)).toBeNull();
  });

  it("refuses an edited mac, including another spelling of the same bytes", () => {
    const token = clientMailToken("summary", tenantId, contactId);
    const last = token.at(-1)!;
    // Flip the last character to its neighbour: the same leading bits may
    // decode to the same bytes, but one link has one spelling.
    const swapped = token.slice(0, -1) + (last === "A" ? "B" : "A");
    expect(readClientMailToken(swapped)).toBeNull();
  });

  it("refuses every malformed shape without throwing", () => {
    const token = clientMailToken("summary", tenantId, contactId);
    for (const raw of [null, 7, "", token.slice(1), `${token}x`, token.replace(".", "-"), token.toUpperCase()]) {
      expect(readClientMailToken(raw)).toBeNull();
    }
  });

  it("will not mint a link for something that is not an id", () => {
    expect(() => clientMailToken("summary", "acme", contactId)).toThrow();
    expect(() => clientMailToken("news", tenantId, "")).toThrow();
  });
});

describe("nobody at the agency can start a mail again that a person has stopped (C69)", () => {
  // The rule is the application's, not the database's: `notification_preference`
  // is class A, so any tenant-principal code COULD write a CONTACT row (the
  // security review's low, recorded in SECURITY.md). This pins the writers: the
  // stop link's service, the contact delete (which only removes), and the
  // member's own settings — which may never name a CONTACT row.
  const SRC = join(__dirname, "..");
  const WRITE = /notificationPreference\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/;
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir)) {
      if (entry === "generated" || entry === "node_modules") continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(entry) && !/\.(test|dbtest)\.tsx?$/.test(entry)) out.push(full);
    }
    return out;
  };

  it("only three files write a notification preference, and the member's own never a CONTACT row", () => {
    const writers = walk(SRC)
      .filter((f) => WRITE.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split(sep).join("/"))
      .sort();
    expect(writers).toEqual(["clients/service.ts", "notify/client-mail-choice.ts", "notify/preferences.ts"]);
    expect(readFileSync(join(SRC, "notify", "preferences.ts"), "utf8")).not.toMatch(/"CONTACT"/);
  });
});

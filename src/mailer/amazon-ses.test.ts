import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

import type { SendEmailCommandInput } from "@aws-sdk/client-sesv2";
import { describe, expect, it } from "vitest";

import { amazonSesTransport, failureOf, isReservedRecipient, MailRefusedError, MailUnansweredError, RecipientRefusedError, sendEmailInput, sesClientSend, withOneMoreTry } from "./amazon-ses";

/**
 * The Amazon SES transport (Phase 5 slice 103, founder decision C71): what it
 * asks SES to send, and what it says when SES refuses. The AWS call is
 * injected, or made to a server on this machine: nothing here reaches AWS.
 */

const config = {
  region: "eu-central-1",
  endpoint: "https://email.eu-central-1.amazonaws.com",
  accessKeyId: "AKIATEST",
  secretAccessKey: "s",
  configurationSet: null,
  allowedRecipients: null,
};
const msg = {
  from: "Fortleva <no-reply@mailer.example.test>",
  to: "person@kund.se",
  subject: "Ämne — åäö",
  text: "Hej\nhttps://os.example.test/x",
};

describe("what SES is asked to send", () => {
  it("one recipient, the From the config owns, the text as UTF-8 — and nothing it was not given", () => {
    expect(sendEmailInput(msg, null)).toEqual({
      FromEmailAddress: "Fortleva <no-reply@mailer.example.test>",
      Destination: { ToAddresses: ["person@kund.se"] },
      Content: {
        Simple: {
          Subject: { Data: "Ämne — åäö", Charset: "UTF-8" },
          Body: { Text: { Data: "Hej\nhttps://os.example.test/x", Charset: "UTF-8" } },
        },
      },
    });
  });

  it("carries the reply address and the configuration set when there are ones", () => {
    const input = sendEmailInput({ ...msg, replyTo: "studio@byra.se" }, "fortleva-feedback");
    expect(input.ReplyToAddresses).toEqual(["studio@byra.se"]);
    expect(input.ConfigurationSetName).toBe("fortleva-feedback");
  });

  it("carries RFC 8058's TWO headers for a one-click unsubscribe — the url in angle brackets", () => {
    const input = sendEmailInput({ ...msg, listUnsubscribe: "https://os.example.test/api/client-summary/unsubscribe/t" }, null);
    expect(input.Content?.Simple?.Headers).toEqual([
      { Name: "List-Unsubscribe", Value: "<https://os.example.test/api/client-summary/unsubscribe/t>" },
      { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
    ]);
  });

  it("adds an HTML body only when a caller gives one", () => {
    expect(sendEmailInput({ ...msg, html: "<p>Hej</p>" }, null).Content?.Simple?.Body?.Html).toEqual({
      Data: "<p>Hej</p>",
      Charset: "UTF-8",
    });
  });

  it("attaches an invoice's PDF as a real attachment, its bytes untouched (slice 109, C79 (a))", () => {
    const content = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const input = sendEmailInput(
      { ...msg, attachments: [{ filename: "faktura-10001.pdf", contentType: "application/pdf", content }] },
      null,
    );
    expect(input.Content?.Simple?.Attachments).toEqual([
      {
        FileName: "faktura-10001.pdf",
        ContentType: "application/pdf",
        ContentDisposition: "ATTACHMENT",
        ContentTransferEncoding: "BASE64",
        RawContent: content,
      },
    ]);
    // No attachment given, none sent — not even an empty list.
    expect(sendEmailInput(msg, null).Content?.Simple).not.toHaveProperty("Attachments");
    expect(sendEmailInput({ ...msg, attachments: [] }, null).Content?.Simple).not.toHaveProperty("Attachments");
  });
});

describe("the transport", () => {
  it("hands the command to SES once", async () => {
    const calls: SendEmailCommandInput[] = [];
    await amazonSesTransport(config, async (input) => {
      calls.push(input);
    })(msg);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.Destination?.ToAddresses).toEqual(["person@kund.se"]);
  });

  it("RE-THROWS A REFUSAL AS ITS NAME AND STATUS — never SES's message, which can quote the address", async () => {
    const refusal = Object.assign(
      new Error("Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: person@kund.se"),
      { name: "MessageRejected", $metadata: { httpStatusCode: 400 } },
    );
    const sendIt = amazonSesTransport(config, async () => {
      throw refusal;
    });
    await expect(sendIt(msg)).rejects.toThrow(/^amazon-ses: MessageRejected \(400\)$/);
    await expect(sendIt(msg)).rejects.not.toThrow(/person@kund\.se/);
  });

  it("REFUSES A RESERVED DOMAIN before SES is asked — every fixture address is one, and each would be a hard bounce", async () => {
    let asked = 0;
    const sendIt = amazonSesTransport(config, async () => {
      asked += 1;
    });
    for (const to of [
      "a@test.invalid",
      "a@e2e-undeliverable.invalid",
      "a@agency.example",
      "a@os.example.test",
      "a@localhost",
      "a@example.com",
      "a@mail.example.org",
      "no-at-sign",
    ]) {
      await expect(sendIt({ ...msg, to }), to).rejects.toThrow("amazon-ses: ReservedRecipientDomain");
      // A RecipientRefusedError — the class the outbox does not count as "the
      // transport is down" (`isRecipientRefusal`).
      await expect(sendIt({ ...msg, to }), to).rejects.toBeInstanceOf(RecipientRefusedError);
    }
    expect(asked).toBe(0);
    // Lookalikes are real domains.
    for (const to of ["a@notexample.com", "a@example.com.se", "a@testing.se"]) {
      expect(isReservedRecipient(to), to).toBe(false);
    }
  });

  it("OFF A DEPLOYMENT, mails only the addresses it was given", async () => {
    const calls: string[] = [];
    const sendIt = amazonSesTransport({ ...config, allowedRecipients: new Set(["me@kund.se"]) }, async (input) => {
      calls.push(input.Destination!.ToAddresses![0]!);
    });
    await sendIt({ ...msg, to: "Me@Kund.se" });
    await expect(sendIt({ ...msg, to: "someone-else@kund.se" })).rejects.toThrow("amazon-ses: RecipientNotAllowedHere");
    await expect(sendIt({ ...msg, to: "someone-else@kund.se" })).rejects.toBeInstanceOf(RecipientRefusedError);
    expect(calls).toEqual(["Me@Kund.se"]);
  });
});

/** What the SDK throws: an error's name, and the status when there was an answer. */
const thrown = (name: string, status?: number, message = "x", code?: string) =>
  Object.assign(new Error(message), { name, ...(status === undefined ? {} : { $metadata: { httpStatusCode: status } }), ...(code === undefined ? {} : { code }) });

describe("failureOf: what the outbox tells apart (slice 146)", () => {
  const says = (e: unknown) => failureOf(e, msg).message;
  const NOT_VERIFIED = "Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: ";

  it("keeps a plain error name and the status, nothing else", () => {
    expect(says(thrown("TooManyRequestsException", 429))).toBe("amazon-ses: TooManyRequestsException (429)");
    expect(says(new Error("boom"))).toBe("amazon-ses: Error");
  });

  it("refuses a name that could smuggle text, and anything that is not an Error", () => {
    expect(says(thrown("Bad name: person@kund.se"))).toBe("amazon-ses: Error");
    expect(says("person@kund.se")).toBe("amazon-ses: Error");
    expect(says({ $metadata: { httpStatusCode: "500" } })).toBe("amazon-ses: Error");
  });

  it("the ADDRESS is refused when SES's answer names it, however it is written", () => {
    const e = failureOf(thrown("MessageRejected", 400, `${NOT_VERIFIED}Person@Kund.se`), msg);
    expect(e).toBeInstanceOf(RecipientRefusedError);
    expect(e.message).toBe("amazon-ses: MessageRejected (400)");
  });

  it("not when it names OURS: a sender SES does not know loses everybody's mail, not one person's", () => {
    for (const named of ["no-reply@mailer.example.test", "person@kund.se, no-reply@mailer.example.test", "something else"]) {
      const e = failureOf(thrown("MessageRejected", 400, NOT_VERIFIED + named), msg);
      expect(e, named).toBeInstanceOf(MailRefusedError);
      expect(e, named).not.toBeInstanceOf(RecipientRefusedError);
    }
  });

  it("a throttle, a fault of theirs and a line that is down refuse nothing", () => {
    for (const e of [thrown("TooManyRequestsException", 429), thrown("InternalFailure", 500), thrown("ServiceUnavailable", 503), thrown("TimeoutError"), thrown("Error", undefined, "connect ECONNREFUSED", "ECONNREFUSED")]) {
      expect(failureOf(e, msg), e.name).not.toBeInstanceOf(MailRefusedError);
      expect(failureOf(e, msg), e.name).not.toBeInstanceOf(MailUnansweredError);
    }
  });

  it("one that was sent and never answered is known as that", () => {
    expect(failureOf(thrown("TimeoutError", undefined, "x", "ETIMEDOUT"), msg)).toBeInstanceOf(MailUnansweredError);
  });
});

describe("one more try, at once", () => {
  /** Fails as told, in turn, then sends; says how often it was asked. */
  async function tried(...failures: Error[]): Promise<{ times: number; threw: unknown }> {
    let times = 0;
    const send = withOneMoreTry(async () => {
      const e = failures[times++];
      if (e) throw e;
    }, 1);
    try {
      await send(sendEmailInput(msg, null));
      return { times, threw: null };
    } catch (threw) {
      return { times, threw };
    }
  }

  it("for a throttle, a fault of theirs, a dropped connection and none at all", async () => {
    for (const e of [thrown("TooManyRequestsException", 429), thrown("ServiceUnavailable", 503), thrown("Error", undefined, "socket hang up", "ECONNRESET"), thrown("TimeoutError")]) {
      expect(await tried(e), e.name).toEqual({ times: 2, threw: null });
    }
  });

  it("not for a mail that was refused, nor for one that may have been taken: it would arrive twice", async () => {
    for (const e of [thrown("MessageRejected", 400), thrown("AccessDenied", 403), thrown("TimeoutError", undefined, "x", "ETIMEDOUT")]) {
      expect(await tried(e), e.name).toEqual({ times: 1, threw: e });
    }
  });

  it("once: the second failure is the answer", async () => {
    const second = thrown("ServiceUnavailable", 503);
    expect(await tried(thrown("ServiceUnavailable", 503), second)).toEqual({ times: 2, threw: second });
  });
});

/** The real client, asked against a server of this test's own. */
describe("the client itself", () => {
  async function against(answer: RequestListener, act: (send: () => Promise<void>) => Promise<void>): Promise<number> {
    let asked = 0;
    const server = createServer((req, res) => {
      asked += 1;
      answer(req, res);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const here = { ...config, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
    const send = amazonSesTransport(here, sesClientSend(here, { connectionTimeout: 500, requestTimeout: 400 }));
    try {
      await act(() => send(msg));
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
    return asked;
  }

  it("a request nobody answers ends by itself, and is made once", async () => {
    const from = Date.now();
    const asked = await against(() => undefined, async (send) => {
      await expect(send()).rejects.toBeInstanceOf(MailUnansweredError);
    });
    expect(asked).toBe(1);
    expect(Date.now() - from).toBeLessThan(5_000);
  });

  it("an address SES refuses, as SES says it", async () => {
    const asked = await against(
      (_, res) => {
        res.writeHead(400, { "content-type": "application/json", "x-amzn-ErrorType": "MessageRejected" });
        res.end(JSON.stringify({ message: "Email address is not verified. The following identities failed the check: person@kund.se" }));
      },
      async (send) => {
        const e: unknown = await send().catch((thrownHere: unknown) => thrownHere);
        expect(e).toBeInstanceOf(RecipientRefusedError);
        expect((e as Error).message).toBe("amazon-ses: MessageRejected (400)");
      },
    );
    expect(asked).toBe(1);
  });

  it("a fault of theirs, gone a moment later: the mail is sent, and nobody hears of it", async () => {
    let first = true;
    const asked = await against(
      (_, res) => {
        res.writeHead(first ? 503 : 200, { "content-type": "application/json" });
        first = false;
        res.end(JSON.stringify({ MessageId: "m-1" }));
      },
      async (send) => {
        await expect(send()).resolves.toBeUndefined();
      },
    );
    expect(asked).toBe(2);
  });
});

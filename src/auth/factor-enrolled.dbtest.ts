import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { hashPassword, symmetricDecrypt } from "better-auth/crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sessionCookieName } from "@/config";
/* eslint-disable no-restricted-imports -- dbtest creates and reads its users through the raw layer */
import { getPlatformClient, runtimeClient } from "@/db/client";
import { resetLocalLimiter } from "@/ratelimit";

import { endSessions } from "./end-sessions";
import { auth } from "./index";

/**
 * TURNING TWO-FACTOR ON (`./factor-enrolled`), against the real instance and
 * schema: what its owner is told, what the answer says when the other sign-ins
 * could not be ended, and a sign-in that was under way at that very moment.
 * That the others DO end is `./auth-audit.dbtest.ts`'s. Users of this file's
 * own, no tenant: a second factor belongs to a person.
 */
vi.mock("./end-sessions", async (original) => {
  const real = await original<typeof import("./end-sessions")>();
  return { ...real, endSessions: vi.fn(real.endSessions) };
});

const platform = getPlatformClient();
const run = randomUUID().slice(0, 8);
const password = `pw-${randomUUID()}`;
const users = { anna: randomUUID(), bert: randomUUID(), carl: randomUUID(), dora: randomUUID() };
type Who = keyof typeof users;
const emailOf = (who: Who) => `enrolled-${who}-${run}@test.invalid`;

const cookies = (headers: Headers): string =>
  headers
    .getSetCookie()
    .filter((c) => !/Max-Age=0/i.test(c))
    .map((c) => c.split(";")[0])
    .join("; ");

const signIn = (who: Who) =>
  auth.api.signInEmail({ body: { email: emailOf(who), password }, returnHeaders: true });

const sessionsOf = (who: Who) => platform.session.count({ where: { userId: users[who] } });

/** What the endpoint answers when `who` turns two-factor on, in a browser of their own. */
async function enrol(who: Who): Promise<Record<string, unknown>> {
  const headers = new Headers({ cookie: cookies((await signIn(who)).headers) });
  await auth.api.enableTwoFactor({ body: { password }, headers });
  const { secret } = await platform.twoFactor.findUniqueOrThrow({ where: { userId: users[who] } });
  const plain = await symmetricDecrypt({ key: process.env["BETTER_AUTH_SECRET"]!, data: secret });
  const { code } = await auth.api.generateTOTP({ body: { secret: plain } });
  return (await auth.api.verifyTOTP({ body: { code }, headers })) as Record<string, unknown>;
}

/** The mails the dev transport wrote to `who`; sent after the answer, so they are waited for. */
async function mailTo(who: Who): Promise<string> {
  const file = join(process.cwd(), ".dev-outbox", "outbox.jsonl");
  const sent = () =>
    (existsSync(file) ? readFileSync(file, "utf8") : "")
      .split("\n")
      .filter((line) => line.includes(emailOf(who)))
      .map((line) => JSON.parse(line) as { subject: string; text: string });
  await expect.poll(sent, { timeout: 15_000, interval: 100 }).toHaveLength(1);
  const [mail] = sent();
  return `${mail!.subject}\n${mail!.text}`;
}

beforeEach(() => resetLocalLimiter());

beforeAll(async () => {
  const hash = await hashPassword(password);
  for (const who of Object.keys(users) as Who[]) {
    const id = users[who];
    const platformRole = who === "carl" ? ("SUPERADMIN" as const) : null;
    await platform.user.create({ data: { id, name: who, email: emailOf(who), emailVerified: true, platformRole } });
    await platform.account.create({
      data: { id: randomUUID(), userId: id, accountId: id, providerId: "credential", password: hash },
    });
  }
});

afterAll(async () => {
  const mine = { in: Object.values(users) };
  const challenges = await platform.verification.findMany({ where: { value: mine }, select: { identifier: true } });
  await platform.verification.deleteMany({
    where: { identifier: { in: challenges.flatMap((c) => [c.identifier, `2fa-attempts-${c.identifier}`]) } },
  });
  await platform.session.deleteMany({ where: { userId: mine } });
  await platform.twoFactor.deleteMany({ where: { userId: mine } });
  await platform.account.deleteMany({ where: { userId: mine } });
  await platform.user.deleteMany({ where: { id: mine } });
  await platform.$disconnect();
  await runtimeClient.$disconnect();
});

describe("turning two-factor on", () => {
  it("tells its owner, by the address and not only on the screen of whoever did it", async () => {
    await signIn("anna");
    const answer = await enrol("anna");
    expect(answer).not.toHaveProperty("othersStillIn");
    expect(await sessionsOf("anna")).toBe(1);

    const mail = await mailTo("anna");
    expect(mail).toContain("Two-factor authentication is on for your Fortleva account");
    expect(mail).toContain("Every other device was signed out.");
    // Somebody else with the password may have done it: both halves of the way back.
    expect(mail).toContain("/reset-password");
    expect(mail).toContain("tell an owner of your workspace");
  });

  it("says so, on the page and in the mail, when the others could not be signed out", async () => {
    await signIn("bert");
    vi.mocked(endSessions).mockRejectedValueOnce(new Error("no database for a moment"));
    // It is on all the same: this is no refusal.
    expect(await enrol("bert")).toMatchObject({ othersStillIn: true, token: expect.any(String) });
    expect((await platform.user.findUniqueOrThrow({ where: { id: users.bert } })).twoFactorEnabled).toBe(true);
    expect(await sessionsOf("bert")).toBe(2);

    const mail = await mailTo("bert");
    expect(mail).toContain("could not be signed out");
    expect(mail).not.toContain("Every other device was signed out.");
  });

  it("sends the console's operator to the runbook: no mailbox resets their password, and no owner their factor", async () => {
    await enrol("carl");
    const mail = await mailTo("carl");
    expect(mail).toContain("RUNBOOK §8");
    expect(mail).not.toContain("/reset-password");
    expect(mail).not.toContain("owner of your workspace");
  });

  it("a sign-in whose password was taken a moment before is asked for the code after all", async () => {
    await platform.twoFactor.create({ data: { id: randomUUID(), userId: users.dora, secret: "x", backupCodes: "x", verified: true } });
    const { internalAdapter } = await auth.$context;
    const create = internalAdapter.createSession;
    const between = vi.spyOn(internalAdapter, "createSession").mockImplementationOnce(async (...args) => {
      // The other browser finishes here: the flag goes on and the others end,
      // this one not yet being among them.
      await platform.user.update({ where: { id: users.dora }, data: { twoFactorEnabled: true } });
      return create(...args);
    });
    try {
      const { headers, response } = await signIn("dora");
      expect(between).toHaveBeenCalledTimes(1);
      expect(response).toMatchObject({ twoFactorRedirect: true });
      expect(cookies(headers)).not.toContain(sessionCookieName("member"));
      expect(await sessionsOf("dora")).toBe(0);
    } finally {
      between.mockRestore();
    }
  });
});

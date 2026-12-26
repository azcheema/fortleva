import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/* eslint-disable no-restricted-imports -- dbtest creates and reads its user through the raw layer */
import { getPlatformClient, runtimeClient } from "@/db/client";
import { sessionCookieName } from "@/config";
import { resetLocalLimiter } from "@/ratelimit";

import { auth } from "./index";
import { COOKIE_KEPT_SECONDS } from "./lasting-cookie";
import { platformAuth } from "./platform";
import { portalAuth } from "./portal";

/**
 * THE BROWSER KEEPS THE SESSION COOKIE; THE SESSION'S ROW SAYS WHEN THE SIGN-IN
 * IS OVER (`./lasting-cookie.ts`), against the real instances and the schema. A
 * user of this file's own and no tenant: sessions belong to users. The portal's
 * half is in `portal.dbtest.ts`, which has a contact to sign in.
 */

const platform = getPlatformClient();
const run = randomUUID().slice(0, 8);
const userId = randomUUID();
const email = `lasting-${run}@test.invalid`;
const password = `pw-${randomUUID()}`;
const COOKIE = sessionCookieName("member");
const DAY = 24 * 60 * 60_000;

beforeAll(async () => {
  resetLocalLimiter();
  await platform.user.create({ data: { id: userId, name: "Lasting", email, emailVerified: true } });
  await platform.account.create({
    data: { id: randomUUID(), userId, accountId: userId, providerId: "credential", password: await hashPassword(password) },
  });
});

afterAll(async () => {
  await platform.session.deleteMany({ where: { userId } });
  await platform.account.deleteMany({ where: { userId } });
  await platform.user.deleteMany({ where: { id: userId } });
  await platform.$disconnect();
  await runtimeClient.$disconnect();
});

/** The one entry for the session's own cookie in an answer. */
const entryOf = (headers: Headers): string => {
  const own = headers.getSetCookie().filter((c) => c.startsWith(`${COOKIE}=`));
  expect(own).toHaveLength(1);
  return own[0]!;
};

/** A new sign-in: what the browser is told to keep, what it sends from then on, and its row. */
async function signIn() {
  const { headers } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const entry = entryOf(headers);
  const cookie = new Headers({ cookie: entry.split(";")[0]! });
  const found = await auth.api.getSession({ headers: cookie });
  return { entry, cookie, id: found!.session.id };
}

const endOf = async (id: string) => (await platform.session.findUniqueOrThrow({ where: { id } })).expiresAt.getTime();

describe("how long a sign-in lasts", () => {
  it("the cookie is written to last, with everything that protects it, and a sign-out ends it", async () => {
    const { entry, cookie } = await signIn();
    expect(entry).toContain(`; Max-Age=${COOKIE_KEPT_SECONDS}`);
    expect(entry).toContain("; HttpOnly");
    expect(entry).toContain("; Secure");
    expect(entry).toContain("; Path=/");
    const attributes = entry.split(";").map((part) => part.trim().split("=")[0]!.toLowerCase());
    expect(attributes).not.toContain("domain");

    const { headers } = await auth.api.signOut({ headers: cookie, returnHeaders: true });
    expect(entryOf(headers)).toContain("; Max-Age=0");
    expect(await auth.api.getSession({ headers: cookie })).toBeNull();
  });

  it("a visit moves the end a week on, and the cookie opens nothing once a week has gone by without one", async () => {
    const { cookie, id } = await signIn();
    // Signed in two days ago: five of the seven are left.
    await platform.session.update({ where: { id }, data: { expiresAt: new Date(Date.now() + 5 * DAY) } });
    expect(await auth.api.getSession({ headers: cookie })).not.toBeNull();
    expect(await endOf(id)).toBeGreaterThan(Date.now() + 6.9 * DAY);

    // The browser still has the cookie, and the row has run out.
    await platform.session.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await auth.api.getSession({ headers: cookie })).toBeNull();
  });

  it("stands last but one, after everything that writes the cookie, and not on the console at all", () => {
    const order = (instance: { options: { plugins?: readonly { id: string }[] } }) =>
      (instance.options.plugins ?? []).map((p) => p.id);
    expect(order(auth).slice(-2)).toEqual(["fortleva-lasting-cookie", "next-cookies"]);
    expect(order(portalAuth).slice(-2)).toEqual(["fortleva-lasting-cookie", "next-cookies"]);
    expect(order(platformAuth)).not.toContain("fortleva-lasting-cookie");
    expect(order(platformAuth).at(-1)).toBe("next-cookies");
  });
});

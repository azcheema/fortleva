import { afterEach, describe, expect, it, vi } from "vitest";

import { PrismaClient } from "@/generated/prisma/client";
import { isPoolTimeout } from "@/lib/domain-error";

import { adapterFor, poolFor } from "./pool";

/** Where Vercel hangs the request a function is answering, and the way to ask for more time. */
const REQUEST = Symbol.for("@vercel/request-context");
const host = globalThis as unknown as Record<symbol, unknown>;

afterEach(() => {
  vi.unstubAllEnvs();
  delete host[REQUEST];
});

const twelveAtOnce = async () => {
  const pool = poolFor(process.env["DATABASE_URL"]!);
  const db = new PrismaClient({ adapter: adapterFor(pool) });
  const one = () => db.$transaction((tx) => tx.$queryRaw`SELECT 1 AS n FROM pg_sleep(0.2)`, { maxWait: 15_000, timeout: 15_000 });
  await Promise.all(Array.from({ length: 12 }, one));
  return { pool, db };
};

describe("a pause between two pages", () => {
  it("on Vercel, a copy asks to stay awake until its last connection is closed", async () => {
    const asked: Promise<unknown>[] = [];
    vi.stubEnv("VERCEL_URL", "a-deployment.test.invalid");
    vi.stubEnv("VERCEL_REGION", "fra1");
    host[REQUEST] = { get: () => ({ waitUntil: (work: Promise<unknown>) => asked.push(work) }) };

    const { pool, db } = await twelveAtOnce();
    expect(pool.totalCount).toBe(12);
    expect(asked.length).toBeGreaterThan(0);

    // This is the moment Vercel may stop the clocks: nothing may be left open to die in its sleep.
    await Promise.all(asked);
    expect(pool.totalCount).toBe(0);

    expect(await db.$queryRaw`SELECT 1 AS n`).toEqual([{ n: 1 }]);
    await db.$disconnect();
  }, 20_000);

  it("anywhere else it asks for nothing", async () => {
    const asked: unknown[] = [];
    host[REQUEST] = { get: () => ({ waitUntil: (work: unknown) => asked.push(work) }) };
    const { db } = await twelveAtOnce();
    expect(asked).toEqual([]);
    await db.$disconnect();
  }, 20_000);
});

describe("when every connection is out", () => {
  /** One connection, and it is there already: a pool's patience is also the time a new one has to be made in, however busy the machine. */
  async function oneConnection() {
    const pool = poolFor(process.env["DATABASE_URL"]!, { max: 1 });
    const db = new PrismaClient({ adapter: adapterFor(pool) });
    await db.$queryRaw`SELECT 1 AS n`;
    return { pool, db };
  }

  /** What the second of two transactions is told when there is one connection for both. */
  async function refusalOf({ poolWaits, maxWait }: { poolWaits?: number; maxWait: number }): Promise<unknown> {
    const { pool, db } = await oneConnection();
    if (poolWaits !== undefined) pool.options.connectionTimeoutMillis = poolWaits;
    let release = (): void => {};
    let begun = (): void => {};
    const inside = new Promise<void>((yes) => (begun = yes));
    const first = db.$transaction(
      async () => {
        begun();
        await new Promise<void>((yes) => (release = yes));
      },
      { timeout: 20_000 },
    );
    await Promise.race([inside, first]);
    const refusal = await db.$transaction((tx) => tx.$queryRaw`SELECT 1 AS n`, { maxWait }).then(
      () => null,
      (e: unknown) => e,
    );
    release();
    await first;
    await db.$disconnect();
    return refusal;
  }

  it("the transaction gives up first, or the pool does: both are told for what they are", async () => {
    const own = await refusalOf({ maxWait: 200 });
    expect(own).toMatchObject({ code: "P2028" });
    expect(isPoolTimeout(own)).toBe(true);

    const pools = await refusalOf({ poolWaits: 200, maxWait: 10_000 });
    expect((pools as { code?: unknown }).code).toBeUndefined();
    expect(isPoolTimeout(pools)).toBe(true);
  }, 30_000);

  it("a transaction that had its connection and ran out of time is not", async () => {
    const { db } = await oneConnection();
    const late = await db
      .$transaction(
        async (tx) => {
          await new Promise((go) => setTimeout(go, 300));
          await tx.$queryRaw`SELECT 1 AS n`;
        },
        { timeout: 100 },
      )
      .catch((e: unknown) => e);
    expect(late).toMatchObject({ code: "P2028" });
    expect(isPoolTimeout(late)).toBe(false);
    await db.$disconnect();
  }, 20_000);
});

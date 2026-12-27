import { createServer, type AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { adapterFor, poolFor } from "./pool";
import { provenHost } from "./proven-host";

const NOWHERE = "postgresql://nobody:nothing@127.0.0.1:1/none";

describe("the pool each role asks through", () => {
  it("is the one Prisma asks through, and Prisma's goodbye closes it", async () => {
    // Handed a pool it does not know for one (a second copy of the driver), the adapter
    // would quietly make another, from settings that are not ours.
    const pool = poolFor(NOWHERE);
    const asked = await adapterFor(pool).connect();
    expect(asked.underlyingDriver()).toBe(pool);
    await asked.dispose();
    expect(pool.ended).toBe(true);
  });

  it("has room for a page that asks twenty things at once, and never waits for ever", () => {
    const { max, connectionTimeoutMillis, idleTimeoutMillis } = poolFor(NOWHERE).options;
    expect({ max, connectionTimeoutMillis, idleTimeoutMillis }).toEqual({
      max: 20,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 5_000,
    });
    expect(poolFor(NOWHERE, { max: 1 }).options).toMatchObject({ max: 1, idleTimeoutMillis: 5_000 });
  });

  it("lets nobody answer in that host's place", () => {
    const address = "postgresql://nobody:nothing@db.example/none?sslmode=require";
    expect(provenHost(address)).not.toBe(address);
    expect(poolFor(address).options).toMatchObject({ connectionString: provenHost(address) });
  });

  it("waits longer than a transaction does, however far away the database is", async () => {
    vi.stubEnv("DATABASE_URL", NOWHERE);
    for (const far of [undefined, "20000"]) {
      vi.resetModules();
      vi.stubEnv("DB_TX_TIMEOUT_MS", far);
      const [{ POOL_LIMITS }, { txOptions }] = await Promise.all([import("./pool"), import("./with-tenant")]);
      expect(txOptions().maxWait).toBe(far === undefined ? 5_000 : 20_000);
      expect(POOL_LIMITS.connectionTimeoutMillis).toBeGreaterThan(txOptions().maxWait);
    }
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("finds out that the other side is gone", () => {
    // What the driver is to do with the line is its own business; that it was told is ours.
    expect(poolFor(NOWHERE).options).toMatchObject({ keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
  });

  it("gives up an address that takes the call and says nothing", async () => {
    const silent = createServer(() => undefined);
    await new Promise<void>((up) => silent.listen(0, "127.0.0.1", up));
    const { port } = silent.address() as AddressInfo;
    const pool = poolFor(`postgresql://nobody:nothing@127.0.0.1:${port}/none`, { connectionTimeoutMillis: 200 });
    await expect(pool.connect()).rejects.toThrow(/timeout/i);
    silent.close();
  });
});

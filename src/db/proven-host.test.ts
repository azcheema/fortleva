import { afterEach, describe, expect, it, vi } from "vitest";

import { provenForMigrations, provenHost } from "./proven-host";

// The settings file of this computer has an address in it that is none of a test's.
vi.mock("dotenv", () => ({ config: () => ({}) }));
afterEach(() => vi.unstubAllEnvs());

const THERE = "postgresql://owner:secret@db.example/fortleva";
const HERE = "postgresql://owner:secret@127.0.0.1:5432/fortleva";
const NEON = "?sslmode=require&channel_binding=require";

describe("whoever answers has to prove to be that host", () => {
  it("whatever an address says about it, or if it says nothing", () => {
    for (const said of ["", "?sslmode=", "?sslmode=allow", "?sslmode=prefer", "?sslmode=require", "?sslmode=verify-ca", "?sslmode=verify-full"]) {
      expect(provenHost(`${THERE}${said}`), said).toBe(`${THERE}?sslmode=verify-full`);
    }
    expect(provenHost(`${THERE}${NEON}`)).toBe(`${THERE}?sslmode=verify-full&channel_binding=require`);
    expect(provenHost(`${THERE}?channel_binding=require&sslmode=require`)).toBe(`${THERE}?channel_binding=require&sslmode=verify-full`);
    expect(provenHost(`${HERE}?sslmode=require`)).toBe(`${HERE}?sslmode=verify-full`);
  });

  it("but not where it says outright that it wants none, nor on this machine", () => {
    for (const said of ["?sslmode=disable", "?sslmode=no-verify"]) expect(provenHost(`${THERE}${said}`)).toBe(`${THERE}${said}`);
    for (const here of [HERE, "postgresql://a:b@localhost/x", "postgresql://a:b@[::1]:5433/x", "postgresql://a@%2Fvar%2Frun%2Fpostgresql/x", "postgresql:///x?host=/tmp"]) {
      expect(provenHost(here)).toBe(here);
    }
    for (const none of ["", "neondb"]) expect(provenHost(none)).toBe(none);
  });

  it("is asked for as the driver reads the address: the last word counts, and a host among them is the host", () => {
    expect(provenHost(`${THERE}?sslmode=disable&sslmode=require`)).toBe(`${THERE}?sslmode=verify-full`);
    expect(provenHost(`${THERE}?sslmode=require&sslmode=disable`)).toBe(`${THERE}?sslmode=require&sslmode=disable`);
    expect(provenHost(`${HERE}?host=db.example`)).toBe(`${HERE}?host=db.example&sslmode=verify-full`);
    expect(provenHost(`${THERE}?host=127.0.0.1`)).toBe(`${THERE}?host=127.0.0.1`);
    expect(provenHost("postgresql://a:b@/x?host=db.example")).toBe("postgresql://a:b@/x?host=db.example&sslmode=verify-full");
    expect(provenHost("postgresql://a:b@/x?host=/tmp")).toBe("postgresql://a:b@/x?host=/tmp");
  });

  it("leaves a password alone that has such words in it", () => {
    const odd = "postgresql://owner:a&sslmode=require&b%2Fc@db.example/fortleva";
    expect(new URL(provenHost(odd)).password).toBe(new URL(odd).password);
    expect(new URL(provenHost(odd)).search).toBe("?sslmode=verify-full");
  });
});

describe("and to Prisma's own programs, in their words", () => {
  it("strictly, and with time to wake, unless the address says how", () => {
    expect(provenForMigrations(`${THERE}${NEON}`)).toBe(`${THERE}${NEON}&sslaccept=strict&connect_timeout=30`);
    expect(provenForMigrations(THERE)).toBe(`${THERE}?sslmode=require&sslaccept=strict&connect_timeout=30`);
    expect(provenForMigrations(`${THERE}?sslaccept=accept_invalid_certs`)).toBe(`${THERE}?sslaccept=accept_invalid_certs&sslmode=require&connect_timeout=30`);
    expect(provenForMigrations(`${THERE}?connect_timeout=60`)).toBe(`${THERE}?connect_timeout=60&sslmode=require&sslaccept=strict`);
    for (const kept of ["", HERE, `${THERE}?sslmode=disable`, `${THERE}?sslmode=no-verify`]) expect(provenForMigrations(kept)).toBe(kept);
  });

  it("which are given it by their settings file", async () => {
    vi.stubEnv("DIRECT_URL", `${THERE}${NEON}`);
    const { default: settings } = await import("../../prisma.config");
    expect(settings.datasource?.url).toBe(`${THERE}${NEON}&sslaccept=strict&connect_timeout=30`);
  });
});

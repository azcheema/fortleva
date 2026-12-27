import { describe, expect, it } from "vitest";

import { addressOf } from "./database-address";

describe("a database's address, taken apart", () => {
  it("is host, port, role, password and database; and its name holds neither of the two that open it", () => {
    const at = addressOf("postgresql://neondb_owner:s%2Fecret@ep-calm-sea-123.eu-central-1.aws.neon.tech/neondb?sslmode=require");
    expect(at).toEqual({
      name: "ep-calm-sea-123.eu-central-1.aws.neon.tech/neondb",
      host: "ep-calm-sea-123.eu-central-1.aws.neon.tech",
      port: 5432,
      user: "neondb_owner",
      password: "s/ecret",
      database: "neondb",
      local: false,
    });
    expect(at!.name).not.toMatch(/owner|ecret/);
  });

  it("is the plain host behind Neon's pooled one", () => {
    expect(addressOf("postgresql://a:b@ep-calm-sea-123-pooler.eu.neon.tech/neondb")!.host).toBe("ep-calm-sea-123.eu.neon.tech");
  });

  it("knows this machine itself, whatever it is called", () => {
    for (const host of ["127.0.0.1:54329", "localhost", "[::1]:5432"]) {
      expect(addressOf(`postgres://app_runtime@${host}/fortleva`), host).toMatchObject({ local: true, password: "", database: "fortleva" });
    }
    expect(addressOf("postgres://a@[::1]:5433/x")).toMatchObject({ host: "::1", port: 5433 });
  });

  it("is nothing where it is none", () => {
    for (const raw of [undefined, "", "neondb", "https://ep-x.neon.tech/neondb", "postgresql://a:b@host", "postgresql://host/neondb", "'postgresql://a:b@h/db'"]) {
      expect(addressOf(raw), String(raw)).toBeNull();
    }
  });
});

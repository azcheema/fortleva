import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { guessableKeysFault, rootKeySettingsFault } from "./root-key-settings";

const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");
const good = { FIELD_ENCRYPTION_KEY: key(1), FIELD_ENCRYPTION_KEY_ID: "2027-01" };

const workflows = ["ci.yml", "neon-smoke.yml"].map((f) => readFileSync(join(process.cwd(), ".github/workflows", f), "utf8")).join("\n");
const valuesInWorkflows = (setting: string): string[] => {
  const found = [...workflows.matchAll(new RegExp(`^\\s*${setting}: (\\S+)`, "gm"))].map((m) => m[1]!);
  expect(found.length, setting).toBeGreaterThan(1);
  return found;
};

describe("the encryption key's settings (slice 147)", () => {
  it("passes a key with a name, alone or with the one before it", () => {
    expect(rootKeySettingsFault(good)).toBeNull();
    expect(rootKeySettingsFault({ ...good, FIELD_ENCRYPTION_KEY_PREVIOUS: "" })).toBeNull();
    expect(rootKeySettingsFault({ ...good, FIELD_ENCRYPTION_KEY_PREVIOUS: `k1:${key(2)}` })).toBeNull();
  });

  it.each([
    ["no key", { FIELD_ENCRYPTION_KEY: undefined }, /^FIELD_ENCRYPTION_KEY is not set/],
    ["a blank key", { FIELD_ENCRYPTION_KEY: "" }, /^FIELD_ENCRYPTION_KEY is not set/],
    ["half a key", { FIELD_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64") }, /32 bytes/],
    ["a key written as hex", { FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("hex") }, /32 bytes/],
    ["no name", { FIELD_ENCRYPTION_KEY_ID: undefined }, /^FIELD_ENCRYPTION_KEY_ID is not set/],
    ["a blank name", { FIELD_ENCRYPTION_KEY_ID: "" }, /^FIELD_ENCRYPTION_KEY_ID is not set/],
    // A dot or a colon would be read as the end of the name, and nothing locked with it would open.
    ["a dot in the name", { FIELD_ENCRYPTION_KEY_ID: "2027.01" }, /letters, digits/],
    ["a colon in the name", { FIELD_ENCRYPTION_KEY_ID: "k:1" }, /letters, digits/],
    ["an old key without a name", { FIELD_ENCRYPTION_KEY_PREVIOUS: key(2) }, /<name>:<key>/],
    ["an old name without a key", { FIELD_ENCRYPTION_KEY_PREVIOUS: "k1:" }, /<name>:<key>/],
    ["an old key cut short", { FIELD_ENCRYPTION_KEY_PREVIOUS: "k1:abcd" }, /<name>:<key>/],
    ["an old key that goes by the new one's name", { FIELD_ENCRYPTION_KEY_PREVIOUS: `2027-01:${key(2)}` }, /same name/],
  ])("refuses %s", (_, over, words) => {
    const fault = rootKeySettingsFault({ ...good, ...over });
    expect(fault).toMatch(words);
    // It is thrown into a build log: no value it read may be in it.
    for (const value of Object.values({ ...good, ...over })) if (value) expect(fault).not.toContain(value);
  });

  it("the names every locked value was given in CI's own runs pass it", () => {
    for (const name of valuesInWorkflows("FIELD_ENCRYPTION_KEY_ID")) {
      expect(rootKeySettingsFault({ ...good, FIELD_ENCRYPTION_KEY_ID: name }), name).toBeNull();
    }
  });
});

describe("keys somebody else could have (slice 147)", () => {
  // As RUNBOOK §11 has them made: 32 random bytes each, in base64.
  const made = () => ({
    FIELD_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
  });

  it("passes what a machine made, every time, whichever way it writes it", () => {
    for (let i = 0; i < 1000; i += 1) {
      expect(guessableKeysFault(made())).toBeNull();
      expect(guessableKeysFault({ ...made(), BETTER_AUTH_SECRET: randomBytes(16).toString("hex") })).toBeNull();
    }
  });

  it("refuses EVERY value that stands in this public repository's own workflows, under either name", () => {
    const settings = ["FIELD_ENCRYPTION_KEY", "BETTER_AUTH_SECRET"] as const;
    for (const setting of settings) {
      for (const value of settings.flatMap(valuesInWorkflows)) {
        const env = { ...good, ...made(), [setting]: value };
        const fault = rootKeySettingsFault(env) ?? guessableKeysFault(env);
        // The secret is no 32 bytes, so as a key it is refused before anybody asks whose it is.
        expect(fault, `${setting}=${value}`).toMatch(new RegExp(`^${setting} (?:is the throwaway one|must be 32 bytes)`));
        expect(fault).not.toContain(value);
      }
    }
    for (const secret of settings.flatMap(valuesInWorkflows)) {
      expect(guessableKeysFault({ ...made(), BETTER_AUTH_SECRET: secret }), secret).toContain("is the throwaway one");
    }
  });

  it("refuses the public key however it is written: it is the bytes that lock", () => {
    const [value] = valuesInWorkflows("FIELD_ENCRYPTION_KEY");
    const written = value!.replace(/=+$/, "");
    expect(written).not.toBe(value);
    expect(rootKeySettingsFault({ ...good, FIELD_ENCRYPTION_KEY: written })).toBeNull();
    expect(guessableKeysFault({ ...made(), FIELD_ENCRYPTION_KEY: written })).toContain("FIELD_ENCRYPTION_KEY is the throwaway one");
  });

  it.each([
    ["a row of zeroes", { FIELD_ENCRYPTION_KEY: key(0) }, /^FIELD_ENCRYPTION_KEY is not random/],
    ["one letter held down", { FIELD_ENCRYPTION_KEY: "A".repeat(44) }, /^FIELD_ENCRYPTION_KEY is not random/],
    ["sixteen characters, twice", { FIELD_ENCRYPTION_KEY: Buffer.from("0123456789abcdef".repeat(2)).toString("base64") }, /^FIELD_ENCRYPTION_KEY is not random/],
    ["a secret somebody thought up", { BETTER_AUTH_SECRET: "naxdor-secret-2027" }, /^BETTER_AUTH_SECRET must be 32 characters/],
    ["no secret", { BETTER_AUTH_SECRET: undefined }, /^BETTER_AUTH_SECRET must be 32 characters/],
    ["zeroes, to be filled in later", { BETTER_AUTH_SECRET: "0".repeat(32) }, /^BETTER_AUTH_SECRET is not random/],
    ["a word until there was enough of it", { BETTER_AUTH_SECRET: "change-me".repeat(4) }, /^BETTER_AUTH_SECRET is not random/],
    ["the number keys, round and round", { BETTER_AUTH_SECRET: "1234567890".repeat(4).slice(0, 32) }, /^BETTER_AUTH_SECRET is not random/],
    ["zeroes with a 1 behind them", { BETTER_AUTH_SECRET: `${"0".repeat(31)}1` }, /^BETTER_AUTH_SECRET is not random/],
    ["zeroes with a 1 before them", { BETTER_AUTH_SECRET: `1${"0".repeat(31)}` }, /^BETTER_AUTH_SECRET is not random/],
    ["one key held down, and then another", { BETTER_AUTH_SECRET: "a".repeat(16) + "b".repeat(16) }, /^BETTER_AUTH_SECRET is not random/],
    ["a word four times and a 1", { BETTER_AUTH_SECRET: `${"password".repeat(4)}1` }, /^BETTER_AUTH_SECRET is not random/],
    ["the quotation marks round it", { BETTER_AUTH_SECRET: `"${made().BETTER_AUTH_SECRET}"` }, /^BETTER_AUTH_SECRET has a space, a quotation mark/],
    ["a space that came with the paste", { BETTER_AUTH_SECRET: `${made().BETTER_AUTH_SECRET} ` }, /^BETTER_AUTH_SECRET has a space/],
    ["and a line break", { FIELD_ENCRYPTION_KEY: `${made().FIELD_ENCRYPTION_KEY}\n` }, /^FIELD_ENCRYPTION_KEY has a space, a quotation mark or a line break/],
    // Typed in groups, as the paper copy is written: the key would open with them, and the secret never again.
    ["a secret in groups of four", { BETTER_AUTH_SECRET: made().BETTER_AUTH_SECRET.replace(/(.{4})(?=.)/g, "$1 ") }, /^BETTER_AUTH_SECRET has a space/],
    ["a key in groups of four", { FIELD_ENCRYPTION_KEY: made().FIELD_ENCRYPTION_KEY.replace(/(.{4})(?=.)/g, "$1 ") }, /^FIELD_ENCRYPTION_KEY has a space/],
  ])("refuses %s, and repeats none of it", (_, over, words) => {
    const fault = guessableKeysFault({ ...made(), ...over });
    expect(fault).toMatch(words);
    for (const value of Object.values(over)) if (value) expect(fault).not.toContain(value.trim());
  });
});

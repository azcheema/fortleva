import { createCipheriv, randomBytes } from "node:crypto";

import { symmetricEncrypt } from "better-auth/crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { checkSavedKeys, formatKeyCheck, refuseSavedKeys, savedKeysFromPipedStdin, verdictOf, type SavedKeys } from "./check-keys-policy";

/** The saved copy of the two keys, tried on rows locked here. The real reading is `check-keys.dbtest.ts`. */
const saved: SavedKeys = {
  encryptionKey: randomBytes(32).toString("base64"),
  encryptionKeyName: "k7",
  signInSecret: randomBytes(24).toString("base64url"),
};
const other = randomBytes(32).toString("base64");

/** A workspace's key, locked as `encryptField` locks it, under a key and a name of the test's choosing. */
const wrapped = (name = saved.encryptionKeyName, key = saved.encryptionKey, dek = randomBytes(32)): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const text = Buffer.concat([cipher.update(dek.toString("base64"), "utf8"), cipher.final()]);
  return ["v1", name, iv.toString("base64url"), text.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
};
let authenticator = "";
let othersAuthenticator = "";
beforeAll(async () => {
  authenticator = await symmetricEncrypt({ key: saved.signInSecret, data: "JBSWY3DPEHPK3PXP" });
  othersAuthenticator = await symmetricEncrypt({ key: "another secret altogether", data: "JBSWY3DPEHPK3PXP" });
});

const read = async (rows: { workspaceKeys: string[]; authenticators: string[] }, copy = saved) => {
  const check = await checkSavedKeys(copy, rows);
  const text = formatKeyCheck(check).join("\n");
  for (const value of [copy.encryptionKey, copy.signInSecret]) expect(text).not.toContain(value);
  return { check, text, verdict: verdictOf(check) };
};

describe("the saved copy of the two keys", () => {
  it("is right when it opens everything there is", async () => {
    const { check, text, verdict } = await read({ workspaceKeys: [wrapped(), wrapped()], authenticators: [authenticator] });
    expect(check).toEqual({
      savedName: "k7",
      workspaceKeys: { all: 2, opened: 2, byItsName: 2, ofOthers: 0 },
      otherNames: [],
      otherKeys: [],
      authenticators: { all: 1, opened: 1 },
    });
    expect(verdict).toBe("right");
    expect(text).toContain('Both are right in this copy: the key named "k7"');
    // One copy is proven by it, and there are two.
    expect(text).toContain("Then try the other copy too");
  });

  it("is wrong when it opens nothing: type it again first, and then change nothing on the server", async () => {
    const { text, verdict } = await read({ workspaceKeys: [wrapped("k7", other), wrapped("k7", other)], authenticators: [authenticator] });
    expect(verdict).toBe("wrong");
    expect(text).toContain("0 of 2");
    expect(text).toContain("WRONG: the encryption key you gave");
    expect(text.indexOf("type slowly")).toBeGreaterThan(-1);
    expect(text.indexOf("Then the server may be the only one that has the right encryption key. Do not change it there")).toBeGreaterThan(text.indexOf("type slowly"));
    expect(text).toContain("look at your other copy, and at the earlier passwords");
    expect(text).not.toMatch(/Both are right|NOT proven|replaced on the server/);

    const secret = await read({ workspaceKeys: [wrapped()], authenticators: [othersAuthenticator] });
    expect(secret.verdict).toBe("wrong");
    expect(secret.text).toContain("WRONG: the sign-in secret you gave");
    expect(secret.text).toContain("type slowly");
    // The newer of two secrets, before anybody has locked anything with it, reads the same as a wrong one.
    expect(secret.text).toContain("Unless it was replaced on the server and nobody has set up two-factor since");
    expect(secret.text).not.toContain("WRONG: the encryption key");

    // The key's name is to be put right on the server, and the secret there is to be left alone: each is named.
    const both = await read({ workspaceKeys: [wrapped("2027-01")], authenticators: [othersAuthenticator] });
    expect(both.text).toMatch(/Give it both: this copy's key[^]*Then the server may be the only one that has the right sign-in secret\. Do not change it there/);
    const neither = await read({ workspaceKeys: [wrapped("k7", other)], authenticators: [othersAuthenticator] });
    expect(neither.text).toContain("Then the server may be the only one that has the right encryption key and the right sign-in secret. Do not change them there");
  });

  // One row that opens proves every character, so nothing may send the operator to look for a wrong one.
  it("that opens some of them is exact: the rest is locked with another, and it says which of the two that makes it", async () => {
    const replaced = await read({ workspaceKeys: [wrapped()], authenticators: [authenticator, othersAuthenticator] });
    expect(replaced.verdict).toBe("unproven");
    expect(replaced.text).toContain("1 of 2");
    expect(replaced.text).toContain("1 of the authenticators are locked with another: it was changed on the server");
    expect(replaced.text).toMatch(/the later of the two, it is right.*two-factor reset/);
    expect(replaced.text).not.toMatch(/WRONG|type slowly|Both are right/);

    const sameName = await read({ workspaceKeys: [wrapped(), wrapped("k7", other)], authenticators: [authenticator] });
    expect(sameName.verdict).toBe("wrong");
    expect(sameName.text).toContain('WRONG: two different keys go by the name "k7"');
    expect(sameName.text).toContain("This copy is one of them; 1 of the workspace keys need the other");
    expect(sameName.text).toContain("your other copy, or an earlier password");
    expect(sameName.text).toContain("change nothing on the server");
    expect(sameName.text).not.toMatch(/type slowly|is not the one in use|Both are right/);

    // A right key under another's name: the name is what is wrong, and only that is said.
    const swapped = await read({ workspaceKeys: [wrapped("2027-01"), wrapped("k7", other)], authenticators: [authenticator] });
    expect(swapped.verdict).toBe("wrong");
    expect(swapped.text).toContain('the database knows it as "2027-01"');
    // And the rest stays shut with this copy: the other key has to be saved too.
    expect(swapped.text).toMatch(/Correct the name in your saved copy, and run this again\.\n1 of the workspace keys are locked with another key, and that one does go by the name "k7"/);
    // The server's own name may belong to the other key: nobody is sent to change it.
    expect(swapped.text).not.toMatch(/WRONG|type slowly|server/);
  });

  it("the right key under a wrong name is wrong too, and the right name is said", async () => {
    const { check, text, verdict } = await read({ workspaceKeys: [wrapped("2027-01")], authenticators: [authenticator] });
    expect(check).toMatchObject({ workspaceKeys: { all: 1, opened: 1, byItsName: 0 }, otherNames: ["2027-01"], otherKeys: [] });
    expect(verdict).toBe("wrong");
    expect(text).toContain('the database knows it as "2027-01"');
    // Both, or a server that holds another key would lock the next workspace with it under this name.
    expect(text).toMatch(/Give it both: this copy's key as\nFIELD_ENCRYPTION_KEY and "2027-01" as FIELD_ENCRYPTION_KEY_ID/);
    expect(text).not.toMatch(/WRONG|more than one name|another key/);
  });

  // Told to correct the name, the operator would correct it back and forth for ever.
  it("one key that goes by two names is right under either, and it says what the server needs for that", async () => {
    const rows = { workspaceKeys: [wrapped(), wrapped("2027-01")], authenticators: [authenticator] };
    for (const [encryptionKeyName, both] of [
      ["k7", '"k7", "2027-01"'],
      ["2027-01", '"2027-01", "k7"'],
    ] as const) {
      const { check, text, verdict } = await read(rows, { ...saved, encryptionKeyName });
      expect(check).toMatchObject({ workspaceKeys: { all: 2, opened: 2, byItsName: 1, ofOthers: 0 } });
      expect(verdict).toBe("right");
      expect(text).toContain(`This one key goes by more than one name: ${both}. Write them all on this copy.`);
      expect(text).toContain("the older name belongs in FIELD_ENCRYPTION_KEY_PREVIOUS");
      expect(text).toContain("Both are right in this copy");
      expect(text).not.toMatch(/WRONG|its name is not/);
    }
    // And another key under one of the two names is still another key.
    const third = await read({ ...rows, workspaceKeys: [...rows.workspaceKeys, wrapped("k7", other)] });
    expect(third.verdict).toBe("wrong");
    expect(third.text).toMatch(/more than one name[^]*WRONG: two different keys go by the name "k7"/);
    // The server has room for ONE older key, and it may be the only one that opens the rest: nobody is sent to overwrite it.
    const replaced = await read({ ...rows, workspaceKeys: [...rows.workspaceKeys, wrapped("k6", other)] });
    const three = await read({ ...rows, workspaceKeys: [...rows.workspaceKeys, wrapped("k5")] });
    for (const { text } of [third, replaced, three]) {
      expect(text).toContain("Change nothing there, and get a developer.");
      expect(text).not.toContain("FIELD_ENCRYPTION_KEY");
    }
  });

  it("what is locked with a key that was replaced says nothing against this one: its own copy is still to be tried", async () => {
    const rows = { workspaceKeys: [wrapped(), wrapped("k6", other), wrapped("k6", other)], authenticators: [authenticator] };
    const { check, text, verdict } = await read(rows);
    expect(check).toMatchObject({ workspaceKeys: { all: 3, opened: 1, byItsName: 1, ofOthers: 2 }, otherNames: [], otherKeys: ["k6"] });
    expect(verdict).toBe("unproven");
    expect(text).toContain('2 of the workspace keys are locked with a key named "k6": run this again with your copy of that one.');
    expect(text).not.toMatch(/WRONG|NOT proven/);
    // And with that one the first key's rows are the others.
    expect((await read(rows, { ...saved, encryptionKey: other, encryptionKeyName: "k6" })).verdict).toBe("unproven");
    // A copy that opens nothing at all has proven nothing, and it may be the name that was mistyped.
    const nothing = await read({ workspaceKeys: [wrapped("k6", other)], authenticators: [authenticator] });
    expect(nothing.verdict).toBe("unproven");
    expect(nothing.text).toContain('NOT proven: it opened nothing, and nothing is locked under the name "k7". Was that name typed');
    expect(nothing.text).toContain('locked with a key named "k6"');
  });

  it("a name out of the database is one line of the terminal, whatever it holds", async () => {
    const { text } = await read({ workspaceKeys: [wrapped(`k6${String.fromCharCode(27)}[2J`, other)], authenticators: [authenticator] });
    expect(text).toContain('named "k6?[2J"');
  });

  it("a key that opens to something that is no workspace's key is not one", async () => {
    const { verdict } = await read({ workspaceKeys: [wrapped("k7", saved.encryptionKey, randomBytes(8))], authenticators: [authenticator] });
    expect(verdict).toBe("wrong");
  });

  it("proves nothing where nothing is locked, and says what to do first", async () => {
    const neither = await read({ workspaceKeys: [], authenticators: [] });
    expect(neither.verdict).toBe("unproven");
    expect(neither.text).toContain("Save one login under Logins");
    expect(neither.text).toContain("nobody has two-factor yet");
    const half = await read({ workspaceKeys: [wrapped()], authenticators: [] });
    expect(half.verdict).toBe("unproven");
    expect(half.text).not.toContain("Save one login");
    // A wrong one is wrong, whatever else could not be tried.
    expect((await read({ workspaceKeys: [wrapped("k7", other)], authenticators: [] })).verdict).toBe("wrong");
  });

  it("does not choke on a row that is not what it should be", async () => {
    const { check, verdict } = await read({ workspaceKeys: ["", "v1.k7.x", "nonsense"], authenticators: ["", "zz"] });
    expect(check.workspaceKeys.opened).toBe(0);
    expect(check.authenticators.opened).toBe(0);
    expect(verdict).toBe("wrong");
  });

  it("is refused before the database is asked when it cannot be a key at all, and says how much was typed", () => {
    expect(refuseSavedKeys(saved)).toBeNull();
    expect(saved.encryptionKey).toHaveLength(44);
    for (const [encryptionKey, words] of [
      ["", /encryption key is empty/],
      [saved.encryptionKey.slice(1), /not whole: 43 characters, 1 too few/],
      [saved.encryptionKey.slice(4), /not whole: 40 characters, 4 too few/],
      [`AB${saved.encryptionKey}`, /not whole: 46 characters, 2 too many/],
      [`!${saved.encryptionKey.slice(1)}`, /not whole: 44 characters is right, but not all of them/],
    ] as const) {
      const refusal = refuseSavedKeys({ ...saved, encryptionKey });
      expect(refusal, encryptionKey).toMatch(words);
      if (encryptionKey) expect(refusal).not.toContain(encryptionKey);
    }
    expect(refuseSavedKeys({ ...saved, encryptionKeyName: "" })).toMatch(/name is empty/);
    // The key itself, pasted where its name was asked for.
    expect(refuseSavedKeys({ ...saved, encryptionKeyName: saved.encryptionKey })).toMatch(/name: .*letters, digits/);
    expect(refuseSavedKeys({ ...saved, signInSecret: "" })).toMatch(/sign-in secret is empty/);
  });

  it("a space at either end is said and never quietly taken away: on the day, it would be another secret", () => {
    for (const [what, over] of [
      ["encryption key", { encryptionKey: `${saved.encryptionKey} ` }],
      ["encryption key's name", { encryptionKeyName: " k7" }],
      ["sign-in secret", { signInSecret: `${saved.signInSecret} ` }],
    ] as const) {
      expect(refuseSavedKeys({ ...saved, ...over }), what).toContain(`the saved ${what} begins or ends with a space`);
    }
  });

  it("nor are the gaps of a paper copy, written in groups of four: the key would open with them, and the secret never", () => {
    const inGroups = (value: string) => value.replace(/(.{4})(?=.)/g, "$1 ");
    expect(refuseSavedKeys({ ...saved, encryptionKey: inGroups(saved.encryptionKey) })).toMatch(/encryption key has a space in it.*without the gaps/);
    expect(refuseSavedKeys({ ...saved, signInSecret: inGroups(saved.signInSecret) })).toMatch(/sign-in secret has a space in it.*without the gaps/);
  });

  // The server refuses to start with one, so a copy that has it would fail on the day it is needed.
  it("nor is a quotation mark that was saved with it", () => {
    for (const [what, over] of [
      ["encryption key", { encryptionKey: `"${saved.encryptionKey}"` }],
      ["encryption key's name", { encryptionKeyName: "'k7'" }],
      ["sign-in secret", { signInSecret: `"${saved.signInSecret}"` }],
    ] as const) {
      const refusal = refuseSavedKeys({ ...saved, ...over });
      expect(refusal, what).toContain(`the saved ${what} has a quotation mark in it`);
      expect(refusal).not.toContain(saved.signInSecret);
    }
  });

  it("comes on a pipe as three lines", () => {
    const { encryptionKey, encryptionKeyName, signInSecret } = saved;
    expect(savedKeysFromPipedStdin(`${encryptionKey}\r\n${encryptionKeyName}\r\n${signInSecret}\r\n`)).toEqual(saved);
    for (const raw of ["", "a\nb\n", "a\nb\nc\nd\n"]) expect(savedKeysFromPipedStdin(raw), raw).toBeNull();
  });
});

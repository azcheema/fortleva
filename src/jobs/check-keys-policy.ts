import { symmetricDecrypt } from "better-auth/crypto";

import { rootKeySettingsFault } from "@/crypto/root-key-settings";
import { openField } from "@/crypto/root-keyring";
import { DEK_BYTES } from "@/crypto/tenant-key-material";

import { forTerminal, pipedLines } from "./operator-cli";

/**
 * DOES THE SAVED COPY OF THE TWO KEYS OPEN WHAT IS LOCKED? (C118; RUNBOOK §5.)
 * Two of a deployment's secrets can never be made again: `FIELD_ENCRYPTION_KEY`,
 * which locks every login in the vault, and `BETTER_AUTH_SECRET`, which locks
 * everybody's authenticator. They are kept a second time, offline, and a copy
 * with one wrong character is found out on the one day it is needed. So it is
 * tried, against the real database, while the right one still exists. EACH COPY
 * is: the one in the password manager by pasting it, the one on paper by typing it.
 *
 * WHAT IS TYPED IS TAKEN AS IT IS. A copy with a space at its end would be another
 * secret on the day it is pasted into a server, so it is refused here and never
 * quietly put right.
 *
 * Pure: `./check-keys` brings the locked rows, `scripts/check-keys.ts` the copy.
 * Nothing here says a key, or any part of one.
 */
export type SavedKeys = {
  readonly encryptionKey: string;
  readonly encryptionKeyName: string;
  readonly signInSecret: string;
};

export type LockedRows = {
  /** Every workspace's own key, locked with the encryption key. */
  readonly workspaceKeys: readonly string[];
  /** Everybody's authenticator secret, locked with the sign-in secret. */
  readonly authenticators: readonly string[];
};

export type KeyCheck = {
  /** The name the copy gives its encryption key. */
  readonly savedName: string;
  readonly workspaceKeys: {
    readonly all: number;
    readonly opened: number;
    /** Of the opened, those that go by the name this copy gives. */
    readonly byItsName: number;
    /** Not opened, and named as another key's: this copy was never meant to. */
    readonly ofOthers: number;
  };
  /** What the database calls the saved key besides its saved name, or instead of it. */
  readonly otherNames: readonly string[];
  /** The names of those other keys. */
  readonly otherKeys: readonly string[];
  readonly authenticators: { readonly all: number; readonly opened: number };
};

/** 32 bytes in base64: what the key was when it was made and saved. */
const KEY_CHARACTERS = 44;

/** What is wrong with a key that is not whole, for somebody who could not see what they typed. */
const notWhole = (typed: number): string =>
  typed === KEY_CHARACTERS
    ? `${typed} characters is right, but not all of them can stand in a key`
    : `${typed} characters, ${Math.abs(typed - KEY_CHARACTERS)} too ${typed < KEY_CHARACTERS ? "few" : "many"}`;

/** Why the copy cannot be tried at all, or null. Says how much was typed, since nobody saw it, and none of it. */
export function refuseSavedKeys(saved: SavedKeys): string | null {
  for (const [what, value] of [
    ["encryption key", saved.encryptionKey],
    ["encryption key's name", saved.encryptionKeyName],
    ["sign-in secret", saved.signInSecret],
  ] as const) {
    if (value === "") return `the saved ${what} is empty.`;
    if (value.trim() !== value) {
      return `the saved ${what} begins or ends with a space. If the space bar was pressed, run this again; if the saved copy has it, take it out there.`;
    }
    if (/\s/.test(value)) return `the saved ${what} has a space in it. Is it written in groups? Run this again and type it without the gaps.`;
    // The server refuses one too (`guessableKeysFault`), so none belongs to any of the three.
    if (/["']/.test(value)) return `the saved ${what} has a quotation mark in it, which is no part of it. Take it out, in the saved copy too, and run this again.`;
  }
  if (Buffer.from(saved.encryptionKey, "base64").length !== DEK_BYTES) {
    return `the saved encryption key is not whole: ${notWhole(saved.encryptionKey.length)}.`;
  }
  const fault = rootKeySettingsFault({ FIELD_ENCRYPTION_KEY: saved.encryptionKey, FIELD_ENCRYPTION_KEY_ID: saved.encryptionKeyName });
  return fault ? `the saved encryption key's name: ${fault}.` : null;
}

export async function checkSavedKeys(saved: SavedKeys, rows: LockedRows): Promise<KeyCheck> {
  const key = Buffer.from(saved.encryptionKey, "base64");
  const otherNames = new Set<string>();
  const otherKeys = new Set<string>();
  let opened = 0;
  let byItsName = 0;
  let ofOthers = 0;
  for (const wrapped of rows.workspaceKeys) {
    // Under whatever name the row gives: the right key under a wrong name is
    // still a copy that would fail on the day, and worth its own sentence. A key
    // that was replaced has rows of its own until each is locked again.
    const name = wrapped.split(".")[1] ?? "";
    if (opensWorkspaceKey(wrapped, name, key)) {
      opened += 1;
      if (name === saved.encryptionKeyName) byItsName += 1;
      else otherNames.add(name);
    } else if (name !== saved.encryptionKeyName) {
      ofOthers += 1;
      otherKeys.add(name);
    }
  }
  let authenticators = 0;
  for (const secret of rows.authenticators) {
    try {
      await symmetricDecrypt({ key: saved.signInSecret, data: secret });
      authenticators += 1;
    } catch {
      // Not opened, which is the answer.
    }
  }
  return {
    savedName: saved.encryptionKeyName,
    workspaceKeys: { all: rows.workspaceKeys.length, opened, byItsName, ofOthers },
    otherNames: [...otherNames].sort(),
    otherKeys: [...otherKeys].sort(),
    authenticators: { all: rows.authenticators.length, opened: authenticators },
  };
}

const opensWorkspaceKey = (wrapped: string, name: string, key: Buffer): boolean => {
  try {
    return Buffer.from(openField(wrapped, new Map([[name, key]])), "base64").length === DEK_BYTES;
  } catch {
    return false;
  }
};

/** Rows this copy should have opened and did not. */
const shut = ({ workspaceKeys: w }: KeyCheck): number => w.all - w.opened - w.ofOthers;

/**
 * NOT THE ONE: it opened nothing at all. A copy that opens a single row is exact to
 * the last character, since nothing else opens one: then what stays shut was locked
 * with something else, and "one wrong character" would send the operator looking for
 * a fault that is not there.
 */
const notTheKey = (check: KeyCheck): boolean => shut(check) > 0 && check.workspaceKeys.opened === 0;
/** The key is exact, and nothing it opens goes by the name the copy gives it. */
const notItsName = ({ workspaceKeys: w }: KeyCheck): boolean => w.opened > 0 && w.byItsName === 0;
const notTheSecret = ({ authenticators: a }: KeyCheck): boolean => a.all > 0 && a.opened === 0;
/** The server's secret was replaced, and somebody's two-factor is still from before that. */
const twoSecrets = ({ authenticators: a }: KeyCheck): boolean => a.opened > 0 && a.opened < a.all;

/**
 * `right`: both proven. `unproven`: nothing is wrong with this copy, and something
 * could not be told by it: nothing is locked with it yet, another key's copy is
 * still to be tried, or there have been two secrets. `wrong`: it is not the one, the
 * key goes by another name, or two keys go by the same one. A key that was given a
 * second name is right under either: what it needs is said, and is the server's.
 */
export function verdictOf(check: KeyCheck): "right" | "unproven" | "wrong" {
  const { workspaceKeys, otherKeys, authenticators } = check;
  if (shut(check) > 0 || notItsName(check) || notTheSecret(check)) return "wrong";
  return workspaceKeys.opened === 0 || otherKeys.length > 0 || twoSecrets(check) || authenticators.all === 0 ? "unproven" : "right";
}

/** What the operator reads. The names are the database's own, so they go through `forTerminal`. */
export function formatKeyCheck(check: KeyCheck): string[] {
  const { savedName, workspaceKeys, otherNames, otherKeys, authenticators } = check;
  const named = (names: readonly string[]) => names.map((name) => `"${forTerminal(name)}"`).join(", ");
  // Only where every lock is this one key's, under one name more, may the server be touched: what stands there now may be the only thing that opens the rest.
  const allThisKeys = otherNames.length === 1 && workspaceKeys.opened === workspaceKeys.all;
  const lines = [
    `workspace keys the saved encryption key opens:     ${workspaceKeys.opened} of ${workspaceKeys.all}`,
    `authenticators the saved sign-in secret opens:     ${authenticators.opened} of ${authenticators.all}`,
  ];
  if (workspaceKeys.all === 0) {
    lines.push("The encryption key is NOT proven: nothing is locked with it yet. Save one login in the vault and run this again.");
  } else if (workspaceKeys.ofOthers === workspaceKeys.all) {
    lines.push(`The encryption key is NOT proven: it opened nothing, and nothing is locked under the name ${named([savedName])}. Was that name typed as it stands in the copy?`);
  }
  if (authenticators.all === 0) {
    lines.push("The sign-in secret is NOT proven: nobody has two-factor yet. Set it up on your account and run this again.");
  }
  if (notItsName(check)) {
    lines.push(`The key is right and its name is not: the database knows it as ${named(otherNames)}. Correct the name in your saved copy, and run this again.`);
    if (shut(check) > 0) {
      lines.push(`${shut(check)} of the workspace keys are locked with another key, and that one does go by the name ${named([savedName])}: you need a copy of that one too.`);
    }
    // The key too, not only its name: the server may hold another one that has locked nothing yet, and would then lock under this name.
    if (allThisKeys) {
      lines.push(
        "If the app cannot open the logins in the vault either, it is the server that is wrong. Give it both: this copy's key as",
        `FIELD_ENCRYPTION_KEY and ${named(otherNames)} as FIELD_ENCRYPTION_KEY_ID. Then Redeploy and Promote.`,
      );
    }
  } else if (otherNames.length > 0) {
    lines.push(
      `This one key goes by more than one name: ${named([savedName, ...otherNames])}. Write them all on this copy.`,
      allThisKeys
        ? "The server opens only what is locked under a name it has: the older name belongs in FIELD_ENCRYPTION_KEY_PREVIOUS, with the same key (RUNBOOK §5)."
        : "The server opens only what is locked under a name it has, and has room for one older. Change nothing there, and get a developer.",
    );
  }
  if (otherKeys.length > 0) {
    lines.push(`${workspaceKeys.ofOthers} of the workspace keys are locked with a key named ${named(otherKeys)}: run this again with your copy of that one.`);
  }
  if (shut(check) > 0 && workspaceKeys.byItsName > 0) {
    lines.push(
      `WRONG: two different keys go by the name ${named([savedName])}. This copy is one of them; ${shut(check)} of the workspace keys need the other.`,
      "Keep this copy and change nothing on the server. The other may be your other copy, or an earlier password of its entry in your password manager.",
    );
  }
  if (twoSecrets(check)) {
    lines.push(
      `The sign-in secret is a real one, and ${authenticators.all - authenticators.opened} of the authenticators are locked with another: it was changed on the server at some time.`,
      "If this copy is the later of the two, it is right, and those people need their two-factor reset (RUNBOOK §8). If it is the earlier, find the later one.",
    );
  }
  if (notTheKey(check)) lines.push("WRONG: the encryption key you gave is not the one in use.");
  if (notTheSecret(check)) {
    lines.push(
      "WRONG: the sign-in secret you gave is not the one in use.",
      "(Unless it was replaced on the server and nobody has set up two-factor since: then this may be the right one, and RUNBOOK §5 says what is left to do.)",
    );
  }
  const wrongOnes = [...(notTheKey(check) ? ["the right encryption key"] : []), ...(notTheSecret(check) ? ["the right sign-in secret"] : [])];
  if (wrongOnes.length > 0) {
    const them = wrongOnes.length === 1 ? "it" : "them";
    lines.push(
      "Run this once more and type slowly: one wrong character is enough, and you cannot see what you type.",
      // Named, because the lines above may send the operator to the server for the other one.
      `Wrong again? Then the server may be the only one that has ${wrongOnes.join(" and ")}. Do not change ${them} there until you have found ${them}:`,
      "look at your other copy, and at the earlier passwords of its entry in your password manager. RUNBOOK §5 has the rest.",
    );
  }
  if (verdictOf(check) === "right") {
    lines.push(
      `Both are right in this copy: the key named ${named([savedName])}, and the sign-in secret.`,
      "Write today's date on the recovery sheet, on the line of the copy you tried. Then try the other copy too.",
    );
  }
  return lines;
}

/** Three lines on a pipe: the encryption key, its name, the sign-in secret. */
export function savedKeysFromPipedStdin(raw: string): SavedKeys | null {
  const lines = pipedLines(raw);
  const [encryptionKey, encryptionKeyName, signInSecret] = lines;
  if (lines.length !== 3 || encryptionKey === undefined || encryptionKeyName === undefined || signInSecret === undefined) return null;
  return { encryptionKey, encryptionKeyName, signInSecret };
}

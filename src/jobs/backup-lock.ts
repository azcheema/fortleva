import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ReadableStream as WebStream } from "node:stream/web";

import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";

/**
 * LOCKING AND OPENING A BACKUP'S FILES (`./backup-format`), in the format `age`,
 * with its author's own library. Whatever goes in is counted and hashed on its
 * way, and never touches the disk unlocked.
 *
 * A file that was cut short, or changed by one bit, does not open: the format
 * proves every 64 KB and the end. WHO made it is not proven by that: anybody can
 * lock something for the public half, which lies on the disk. So the manifest,
 * which names all the rest by its checksum, carries a seal (`sealOf`) that takes
 * the secret half.
 */
export type Measured = { readonly bytes: number; readonly sha256: string };

/** What was in a locked file is not what should have been. */
export class BackupDamaged extends Error {
  override name = "BackupDamaged";
}

export type BackupKey = { readonly secret: string; readonly lockedFor: string };

/** A new key. The kind a computer of the future cannot break either, since a disk in a drawer has time. */
export async function newBackupKey(): Promise<BackupKey> {
  const secret = await generateHybridIdentity();
  return { secret, lockedFor: await identityToRecipient(secret) };
}

/** The public half of a secret key, or null when the line is not one. */
export async function publicHalfOf(secret: string): Promise<string | null> {
  try {
    return await identityToRecipient(secret.trim());
  } catch {
    return null;
  }
}

/**
 * The key a folder is locked for, from the line somebody typed, or why it is not
 * that one. Any key at all will do for a folder that has none yet (null).
 */
export async function keyOf(line: string, lockedFor: string | null): Promise<BackupKey | string> {
  const secret = line.trim();
  const half = await publicHalfOf(secret);
  if (half === null) return "that is not a backup key. It is one line that begins with AGE-SECRET-KEY.";
  if (lockedFor !== null && half !== lockedFor) {
    return (
      "that is not the key of this folder. If you have a key for each of two disks, it is the other one. If you have only this one, " +
      "somebody has changed the folder: trust nothing in it, and make a new, empty one on another disk (RUNBOOK §4)."
    );
  }
  return { secret, lockedFor: half };
}

/** Under a backup's name and its manifest, by whoever has the secret half. */
export const sealOf = (secret: string, name: string, manifest: Uint8Array): string =>
  createHmac("sha256", Buffer.from(hkdfSync("sha256", secret.trim(), "", "fortleva backup seal", 32)))
    .update(`${name}\n`)
    .update(manifest)
    .digest("hex");

export function isSealedBy(secret: string, name: string, manifest: Uint8Array, seal: string): boolean {
  const [ours, theirs] = [sealOf(secret, name, manifest), seal.trim()].map((s) => Buffer.from(s, "utf8")) as [Buffer, Buffer];
  return ours.length === theirs.length && timingSafeEqual(ours, theirs);
}

/**
 * Takes a new name, or fails: nothing in a backup is ever written over. A
 * failure in what is being read leaves the half-written file, for the caller.
 */
export async function lockInto(path: string, lockedFor: string, plain: AsyncIterable<Uint8Array>): Promise<Measured> {
  const hash = createHash("sha256");
  let bytes = 0;
  async function* measured(): AsyncGenerator<Uint8Array> {
    for await (const chunk of plain) {
      hash.update(chunk);
      bytes += chunk.byteLength;
      yield chunk;
    }
  }
  const encrypter = new Encrypter();
  encrypter.addRecipient(lockedFor);
  const locked = await encrypter.encrypt(WebStream.from(measured()) as unknown as ReadableStream<Uint8Array>);
  // `flush`: done is when the disk has it, not when the computer means to give it to the disk, which may be unplugged by then.
  await pipeline(Readable.fromWeb(locked as unknown as WebStream<Uint8Array>), createWriteStream(path, { flags: "wx", flush: true }));
  return { bytes, sha256: hash.digest("hex") };
}

/** What a locked file holds, piece by piece; throws when it is damaged or the key is another. */
export async function* openLocked(path: string, secret: string): AsyncGenerator<Uint8Array> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(secret);
  const plain = await decrypter.decrypt(Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>);
  yield* plain as unknown as AsyncIterable<Uint8Array>;
}

/** The same, held against what it should be: the last piece is followed by a refusal when it is not. */
export async function* openExpected(path: string, secret: string, expected: Measured): AsyncGenerator<Uint8Array> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of openLocked(path, secret)) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    yield chunk;
  }
  if (bytes !== expected.bytes || hash.digest("hex") !== expected.sha256) throw new BackupDamaged("the content is not what was locked");
}

export async function wholeOf(pieces: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of pieces) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** How large a file of so many bytes is once it is locked for this one key. */
export async function lockedSizeOf(lockedFor: string): Promise<(bytes: number) => number> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(lockedFor);
  const empty = (await encrypter.encrypt(new Uint8Array())).byteLength;
  // A header, a nonce, and 16 bytes for every 64 KB begun; an empty file has one of them too.
  return (bytes) => empty - 16 + bytes + 16 * Math.max(1, Math.ceil(bytes / 65_536));
}

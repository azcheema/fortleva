import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { putFile, sha256Hex, STANDSTILL_MS } from "./send-file";

/** A browser's own request, answered by the test. */
class Request {
  static last: Request;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  opened: string[] = [];
  headers: Record<string, string> = {};
  sent: unknown = null;
  constructor() {
    Request.last = this;
  }
  open(method: string, url: string) {
    if (url === "") throw new SyntaxError("no address");
    this.opened = [method, url];
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.sent = body;
  }
  abort() {
    this.onabort?.();
  }
  answers(status: number) {
    this.status = status;
    this.onload?.();
  }
  moves(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
}

const to = {
  url: "https://storage.test/key",
  headers: { "Content-Type": "image/png", "Content-Length": "3", "x-amz-checksum-sha256": "its fingerprint" },
};
const file = new Blob(["abc"]);

describe("a file's fingerprint", () => {
  it("is the one everybody computes", async () => {
    expect(await sha256Hex(file)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("a file's bytes to the storage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("XMLHttpRequest", Request);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("are put at the signed address with the headers signed with it, and the share that has gone is told", async () => {
    const shares: number[] = [];
    const put = putFile(to, file, { onShare: (share) => shares.push(share) });
    expect(Request.last.opened).toEqual(["PUT", to.url]);
    // But for the length, which a browser lets no page set.
    expect(Request.last.headers).toEqual({ "Content-Type": "image/png", "x-amz-checksum-sha256": "its fingerprint" });
    expect(Request.last.sent).toBe(file);
    Request.last.moves(1, 4);
    Request.last.moves(4, 4);
    Request.last.answers(200);
    expect(await put).toBe(true);
    expect(shares).toEqual([0.25, 1]);
  });

  it("have not arrived when the storage says no, or the line is gone, or the address is none", async () => {
    const refused = putFile(to, file);
    Request.last.answers(403);
    expect(await refused).toBe(false);
    const dropped = putFile(to, file);
    Request.last.onerror?.();
    expect(await dropped).toBe(false);
    expect(await putFile({ ...to, url: "" }, file)).toBe(false);
  });

  it("are given up after a minute in which nothing moved, however long the whole takes", async () => {
    let arrived: boolean | null = null;
    void putFile(to, file).then((r) => (arrived = r));
    for (let i = 1; i <= 5; i += 1) {
      await vi.advanceTimersByTimeAsync(STANDSTILL_MS - 1);
      Request.last.moves(i, 10);
    }
    expect(arrived).toBeNull();
    await vi.advanceTimersByTimeAsync(STANDSTILL_MS);
    expect(arrived).toBe(false);
  });

  it("stop at once when they are told to, and do not start after it", async () => {
    const stop = new AbortController();
    const put = putFile(to, file, { stop: stop.signal });
    stop.abort();
    expect(await put).toBe(false);
    const before = Request.last;
    expect(await putFile(to, file, { stop: stop.signal })).toBe(false);
    expect(Request.last).toBe(before);
  });
});

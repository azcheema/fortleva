import { beforeEach, expect, it, vi } from "vitest";

const asked = { headers: new Headers() };
vi.mock("next/headers", () => ({ headers: () => Promise.resolve(asked.headers) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirected to ${to}`);
  },
}));

import { SERVER_ACTION_HEADER } from "@/lib/action-failure";

import { noDownload, toDownload } from "./download";

const FILE = "https://storage.example/a-file?signature=1";

beforeEach(() => {
  asked.headers = new Headers();
});

it("tells the page's script where the file is: a redirect to another host would break every later action on the page", async () => {
  asked.headers = new Headers({ [SERVER_ACTION_HEADER]: "00ab" });
  await expect(toDownload(FILE)).resolves.toEqual({ url: FILE });
});

it("sends a form the browser posted by itself, with no script to answer, to the file", async () => {
  await expect(toDownload(FILE)).rejects.toThrow(`redirected to ${FILE}`);
});

it("says why there is no file to the script, and takes a press without one back to the page", async () => {
  await expect(noDownload("Not now.", "/files?error=files.notFound")).rejects.toThrow("redirected to /files?error=files.notFound");
  asked.headers = new Headers({ [SERVER_ACTION_HEADER]: "00ab" });
  await expect(noDownload("Not now.", "/files?error=files.notFound")).resolves.toEqual({ ok: false, message: "Not now." });
});

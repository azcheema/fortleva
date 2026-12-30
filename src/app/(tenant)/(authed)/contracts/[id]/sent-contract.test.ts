import { NextIntlClientProvider } from "next-intl";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import en from "@/messages/en.json";
import sv from "@/messages/sv.json";
import type { ContractSignatureView } from "@/modules/contracts";

/**
 * WHAT THE AGENCY READS OF A CLIENT'S SIGNATURE (slice 159; C121 (c)): that it
 * was confirmed with a password only where one was asked for. A signature from
 * before says when it was made and no more; whoever stands on it in a dispute
 * must not be told of a check nobody made.
 */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("../actions", () => ({}));
vi.mock("@/components/contracts/contract-body-editor", () => ({ ContractBodyEditor: () => null }));

const { SentContract } = await import("./sent-contract");

const decidedAt = new Date("2026-12-30T10:00:00.000Z");
const agency: ContractSignatureView = {
  party: "TENANT",
  signerName: "Maja Manager",
  status: "SIGNED",
  typedName: "Maja Manager",
  decidedAt,
  declineReason: null,
  confirmedWith: null,
};

function page(client: Pick<ContractSignatureView, "status" | "confirmedWith">, locale: "en" | "sv"): string {
  const props = {
    contractId: "k1",
    status: client.status === "SIGNED" ? "SIGNED" : "DECLINED",
    body: null,
    signatures: [agency, { ...agency, ...client, party: "CLIENT", signerName: "Eva Ek", typedName: client.status === "SIGNED" ? "Eva Ek" : null }],
    hasSignedPdf: true,
    contentSha256: null,
    canSend: false,
    canCreate: false,
    replaced: false,
    mustBeSentAgain: false,
    signerShutOut: false,
  } satisfies ComponentProps<typeof SentContract>;
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, timeZone: "UTC", messages: { en, sv }[locale] } as ComponentProps<typeof NextIntlClientProvider>,
      createElement(SentContract, props),
    ),
  );
}

describe.each([
  ["en", "confirmed with their password"],
  ["sv", "bekräftat med lösenord"],
] as const)("a client's signature on the agency's page, in %s", (locale, words) => {
  const said = (client: Parameters<typeof page>[0]) => page(client, locale).split(words).length - 1;

  it("was confirmed with a password when it was, and says so of nobody else's", () => {
    expect(said({ status: "SIGNED", confirmedWith: "PASSWORD" })).toBe(1);
  });

  it("says nothing of one that was made before anybody was asked, nor of a contract declined", () => {
    expect(said({ status: "SIGNED", confirmedWith: null })).toBe(0);
    expect(said({ status: "DECLINED", confirmedWith: null })).toBe(0);
  });
});

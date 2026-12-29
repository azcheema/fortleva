import type { TenantDb } from "@/db";
import { namedUpTo, type NamedOrCounted } from "@/lib/named-or-counted";

import { sentToFormerAddress, signerShutOut } from "./signer-address";

export type SentContract = { readonly id: string; readonly title: string; readonly sentAt: Date | null };

export type ClientContracts = {
  /** The client has it to sign, in a portal that is open: the one that has waited longest first. */
  readonly toSign: NamedOrCounted<SentContract>;
  /** Whoever signs it has another address since: it waits for nobody there, and the team sends it again. */
  readonly toSendAgain: NamedOrCounted<SentContract>;
  /** Whoever signs it is no longer a main contact with access: the team gives that back, or sends it to somebody else. */
  readonly shutOut: NamedOrCounted<SentContract>;
};

/**
 * ONE CLIENT'S CONTRACTS THAT ARE OUT, FOR THE CLIENT'S FIRST PAGE (slice 158): whom each
 * of them waits for, as the contracts' own list says it.
 *
 * INSIDE THE CALLER'S MEMBER TRANSACTION (`clients/glance.ts`), which has asked for
 * `contract:view` on all four gates AND that the client is the reader's own.
 */
export async function readClientContracts(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
  portalOpen: boolean,
): Promise<ClientContracts> {
  const sent = await tx.contract.findMany({
    where: { tenantId, clientId, status: "SENT" },
    orderBy: [{ sentAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true, sentAt: true },
  });
  const ids = sent.map((c) => c.id);
  const former = await sentToFormerAddress(tx, tenantId, ids);
  const out = await signerShutOut(tx, tenantId, ids);
  return {
    toSign: namedUpTo(portalOpen ? sent.filter((c) => !former.has(c.id) && !out.has(c.id)) : []),
    toSendAgain: namedUpTo(sent.filter((c) => former.has(c.id))),
    shutOut: namedUpTo(sent.filter((c) => out.has(c.id) && !former.has(c.id))),
  };
}

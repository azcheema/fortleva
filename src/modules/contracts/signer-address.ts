import type { TenantDb } from "@/db";

/**
 * A CONTRACT IS SIGNED FROM THE ADDRESS IT NAMES (slice 144). Sending writes the
 * signer's address into the record, and the signed copy prints it beside the
 * signature. Once that person's address has been changed — the same person at a
 * new one, or whoever took over from them — a signature would stand beside an
 * address nobody signed from. So such a contract waits for nobody: it cannot be
 * signed, both sides' pages say so, and the agency sends it again.
 *
 * ASKED WHERE IT IS READ AND SIGNED, never when an address changes: there is more
 * than one way to change one, and a contract may be on its way out at that very
 * moment.
 *
 * It answers with contract ids and nothing else: the portal's own files may not
 * name the column this compares (`portal-projections.test.ts`). So does the next one.
 */
export async function sentToFormerAddress(
  tx: TenantDb,
  tenantId: string,
  contractIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (contractIds.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ contract_id: string }[]>`
    SELECT s.contract_id
      FROM contract_signature s
      JOIN contact c ON c.tenant_id = s.tenant_id AND c.id = s.signer_contact_id
     WHERE s.tenant_id = ${tenantId} AND s.contract_id = ANY(${[...contractIds]}::text[])
       AND s.party = 'CLIENT' AND s.status = 'PENDING'
       AND lower(s.signer_email) <> lower(c.email)`;
  return new Set(rows.map((r) => r.contract_id));
}

/**
 * …AND BY A MAIN CONTACT WHOSE ACCESS IS OPEN (slice 158). The database lets the
 * person a contract names sign it only while they are both
 * (`portal_signature_decide`). Paused, ended or made a helper since, they never
 * can, and the page went on saying that it waits for their signature. Only the team
 * can put that right. One who has been asked in again is not among these: they sign
 * as soon as they come.
 */
export async function signerShutOut(
  tx: TenantDb,
  tenantId: string,
  contractIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (contractIds.length === 0) return new Set();
  const rows = await tx.$queryRaw<{ contract_id: string }[]>`
    SELECT s.contract_id
      FROM contract_signature s
      LEFT JOIN contact c ON c.tenant_id = s.tenant_id AND c.id = s.signer_contact_id
     WHERE s.tenant_id = ${tenantId} AND s.contract_id = ANY(${[...contractIds]}::text[])
       AND s.party = 'CLIENT' AND s.status = 'PENDING'
       AND (c.id IS NULL OR c.portal_profile <> 'CONTACT_PRIMARY' OR c.portal_status NOT IN ('ACTIVE', 'INVITED'))`;
  return new Set(rows.map((r) => r.contract_id));
}

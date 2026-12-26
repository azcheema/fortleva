import type { TenantDb } from "@/db";

/**
 * A SECURITY NOTICE TO THE OWNERS: every ACTIVE one is mailed, in the act's own
 * transaction, whatever their email level — never at a suppressed address (the
 * act goes ahead all the same). The one whose own sign-in did it is mailed too:
 * that is who has to know when it was not them.
 *
 * The mail names nothing (a LINK, never data: ARC-09) and carries no `Reply-To`
 * (`MAIL_WITHOUT_REPLY_TO`): an answer would go to an address an admin may set.
 * `key` is what makes it once: per invoice, per invitation, or per moment.
 */
export async function noticeToOwners(
  tx: TenantDb,
  tenantId: string,
  mail: { readonly kind: string; readonly key: string; readonly params?: Record<string, string> },
): Promise<void> {
  const owners = await tx.member.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      memberRoles: { some: { role: { isSystem: true, templateKey: "owner" } } },
    },
    select: { id: true, user: { select: { email: true, locale: true } } },
    orderBy: { id: "asc" },
  });
  const receivers = owners.flatMap((o) =>
    o.user.email ? [{ id: o.id, email: o.user.email.toLowerCase(), locale: o.user.locale === "sv" ? "sv" : "en" }] : [],
  );
  if (receivers.length === 0) return;
  const suppressed = new Set(
    (
      await tx.emailSuppression.findMany({
        where: { email: { in: receivers.map((r) => r.email) } },
        select: { email: true },
      })
    ).map((s) => s.email),
  );
  const data = receivers
    .filter((r) => !suppressed.has(r.email))
    .map((r) => ({
      tenantId,
      idempotencyKey: `${mail.key}:MEMBER:${r.id}`,
      receiverType: "MEMBER" as const,
      receiverId: r.id,
      toEmail: r.email,
      kind: mail.kind,
      locale: r.locale,
      ...(mail.params ? { params: mail.params } : {}),
      notificationIds: [],
    }));
  if (data.length > 0) await tx.emailOutbox.createMany({ data, skipDuplicates: true });
}

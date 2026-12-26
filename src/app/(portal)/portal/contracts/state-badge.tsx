import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import type { PortalContractRow, PortalContractStatus } from "@/modules/contracts/portal";

const VARIANT: Record<PortalContractStatus, "brand" | "danger" | "success" | "neutral"> = {
  SENT: "brand",
  SIGNED: "success",
  DECLINED: "danger",
  WITHDRAWN: "neutral",
};

/** Where a client's contract stands, in words (slice 112b2) — the list's and the contract page's one badge. */
export function ContractStateBadge({
  contract: { status, waitingForYou, mustBeSentAgain },
}: {
  contract: Pick<PortalContractRow, "status" | "waitingForYou" | "mustBeSentAgain">;
}) {
  const t = useTranslations("portal.contracts.state");
  return (
    <Badge variant={mustBeSentAgain ? "caution" : VARIANT[status]} data-testid="portal-contract-state" data-status={status}>
      {t(mustBeSentAgain ? "SEND_AGAIN" : waitingForYou ? "SENT_YOU" : status)}
    </Badge>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useFailureText } from "@/components/use-reach";
import { SIGNED_OUT } from "@/lib/action-failure";

import type { VaultRefusalCode } from "./vault-call";

/**
 * One way to say a vault refusal: a toast in the member's words, and —
 * where the page itself is now wrong — a refresh. A stale factor means the
 * vault has locked itself, so the refresh draws the door; a credential
 * that is gone leaves the list. A SESSION THAT ENDED refreshes nothing: the
 * page would go to the sign-in form with what is typed in the row beside it,
 * so it stays and says where to sign in, as everywhere (UI.md §5.10).
 */
export function useVaultFailure(
  /** Whose words: the staff vault's, or the client's logins page (slice 91), where "vault" is not a word they know. */
  namespace: "vault.errors" | "portal.logins.errors" = "vault.errors",
): (code: VaultRefusalCode) => void {
  const t = useTranslations(namespace);
  const failure = useFailureText();
  const router = useRouter();
  return (code) => {
    if (code === "SIGNED_OUT") {
      toast.error(failure({ digest: SIGNED_OUT }));
      return;
    }
    if (code === "UPDATED") {
      toast.error(failure({ name: "UnrecognizedActionError" }));
      return;
    }
    toast.error(t(code));
    if (code === "MFA_REQUIRED" || code === "NOT_FOUND") router.refresh();
  };
}

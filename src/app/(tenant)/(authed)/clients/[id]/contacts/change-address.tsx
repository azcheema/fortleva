"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import type { PortalAccessStatus } from "@/clients/portal-status";
import type { ContactRow } from "@/clients/service";
import { Callout, Field } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFocusReturn } from "@/components/ui/use-focus-return";
import { useFailureText } from "@/components/use-reach";
import { isActionRedirect } from "@/lib/action-redirect";
import { REST_TRIGGER, restBoxClass } from "@/lib/control-classes";
import { cn } from "@/lib/utils";

import { changeContactAddressAction } from "../actions";

/**
 * THE ADDRESS OF SOMEBODY WITH ACCESS, at rest: it looks like every other value
 * of the row and answers to the same press, but opens the dialog below. As a
 * field that saves itself, a slip of the keyboard would have signed a client out
 * and mailed a stranger the way in (slice 144).
 */
export function AddressTrigger({ address, onOpen }: { address: string; onOpen: () => void }) {
  const t = useTranslations("clients.contacts");
  const tEdit = useTranslations("common.inlineEdit");
  return (
    <button
      type="button"
      data-slot="contact-address"
      aria-haspopup="dialog"
      aria-label={tEdit("trigger", { label: t("email"), value: address })}
      title={address}
      onClick={onOpen}
      // As every other value of the row opens (`inline-edit.tsx`).
      onKeyDown={(e) => {
        if (e.key !== "F2") return;
        e.preventDefault();
        onOpen();
      }}
      className={cn(REST_TRIGGER, restBoxClass({ density: "table" }))}
    >
      <span className="min-w-0 truncate">{address}</span>
    </button>
  );
}

/**
 * WHAT A NEW ADDRESS DOES, SAID BEFORE IT IS DONE: the old one stops opening the
 * portal, and the new one is invited. Drawn beside the row's `<AutoForm>`, never
 * in it — a field in here would be saved by the row as its own.
 */
export function ChangeAddressDialog({
  clientId,
  contact,
  access,
  portalOpen,
  askedToSign,
  onClose,
}: {
  clientId: string;
  contact: Pick<ContactRow, "id" | "name" | "email">;
  access: PortalAccessStatus;
  /** Whether an invitation can be sent; the address can be changed either way (C48). */
  portalOpen: boolean;
  /** A contract waits for their signature, under the address they have now (`signer-address.ts`). */
  askedToSign: boolean;
  onClose: () => void;
}) {
  const t = useTranslations("clients.contacts.changeAddress");
  const tContacts = useTranslations("clients.contacts");
  const tCommon = useTranslations("common");
  const failure = useFailureText();
  const focusReturn = useFocusReturn();
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  // As it stood when this was opened: one a colleague has changed since is not
  // put back by a press on an untouched field.
  const [stood] = useState(contact.email);
  const [address, setAddress] = useState(contact.email);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = address.trim().toLowerCase();
  const ready = !busy && typed !== "" && typed !== stood && typed !== contact.email;

  // The field was disabled while it saved, which dropped the focus to the page
  // behind, where a letter is a shortcut.
  useEffect(() => {
    if (refusal !== null && !busy) field.current?.focus();
  }, [refusal, busy]);

  const save = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const r = await changeContactAddressAction(clientId, contact.id, address);
      if (!r.ok) return setRefusal(r.message);
      if (r.caution) toast.warning(r.message);
      else toast.success(r.message);
      onClose();
    } catch (e) {
      if (!isActionRedirect(e)) setRefusal(failure(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Never closed while it saves: a refusal is shown in here and nowhere else.
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent {...focusReturn} className="sm:max-w-md" data-testid="change-address">
        <DialogHeader>
          <DialogTitle>{t("title", { name: contact.name })}</DialogTitle>
          <DialogDescription>
            {portalOpen || access === "SUSPENDED" ? t(`effect.${access}`) : t(`portalOff.${access}`)}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void save();
          }}
        >
          {askedToSign ? <Callout tone="caution">{t("contractOut")}</Callout> : null}
          <Field label={tContacts("email")} htmlFor={fieldId} hint={t("somebodyElse", { name: contact.name })}>
            <Input
              id={fieldId}
              ref={field}
              type="email"
              inputMode="email"
              autoComplete="off"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              disabled={busy}
              required
            />
          </Field>
          {refusal ? (
            <Callout tone="danger" role="alert">
              {refusal}
            </Callout>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={!ready}>
              {busy ? t("submitting") : t("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

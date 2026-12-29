"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ActionForm } from "@/components/action-form";
import { Disclosure, Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useFormAction } from "@/components/use-reach";
import { withCurrentOption } from "@/lib/inline-edit";
import { cn } from "@/lib/utils";

import { createServiceAction } from "../actions";
import { DAY_MAX, DAY_MIN, HOW_OFTEN, type HowOften } from "./agreement-shape";

/**
 * A NEW AGREEMENT: what they buy, how often, the price, and the day it renews. The
 * three that most agreements never need — another currency, an end, one of the client's
 * projects — wait behind "More choices" (slice 158: it was nine fields, two of which
 * asked the same thing, and one of those was switched off half the time).
 *
 * The form itself is a fold: open while the client has no agreement, so that whoever
 * comes to write the first one meets it, and closed after that, under the list. It
 * stays as it is while the page is on the screen: the first one saved does not fold it
 * away from under the hand that would write the second. The button in the empty box
 * opens it if need be (`JumpLink`): the last agreement deleted leaves it folded.
 */
export function NewAgreement({
  clientId,
  projects,
  currencies,
  defaultCurrency,
  first,
  invoicing,
}: {
  clientId: string;
  projects: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  currencies: readonly string[];
  /** The workspace's own currency (`finance.currencyDefault`). */
  defaultCurrency: string;
  /** There is none yet. */
  first: boolean;
  /** Invoices are drafted for what renews: the module is open. */
  invoicing: boolean;
}) {
  const t = useTranslations("clients.services");
  const [open] = useState(first);
  const [howOften, setHowOften] = useState<HowOften>("MONTHLY");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [state, action, pending] = useFormAction(createServiceAction);
  useEffect(() => {
    if (state?.ok) toast.success(state.message);
  }, [state]);
  const recurring = howOften !== "ONCE";

  return (
    <Disclosure label={t("add")} open={open} className="-ml-2.5" contentClassName="ml-2.5">
      <ActionForm
        action={action}
        answer={state}
        saved="clear"
        onReset={() => {
          setHowOften("MONTHLY");
          setCurrency(defaultCurrency);
        }}
        className="grid grid-cols-2 items-end gap-3 sm:grid-cols-5"
        data-testid="new-agreement"
      >
        <input type="hidden" name="clientId" value={clientId} />
        <Field label={t("name")} htmlFor="s-name" className="col-span-2">
          <Input id="s-name" name="name" required maxLength={200} placeholder={t("namePlaceholder")} disabled={pending} />
        </Field>
        <Field label={t("howOften")} htmlFor="s-how-often">
          <NativeSelect
            id="s-how-often"
            name="howOften"
            value={howOften}
            onChange={(e) => setHowOften(HOW_OFTEN.find((h) => h === e.target.value) ?? "MONTHLY")}
            disabled={pending}
          >
            {HOW_OFTEN.map((h) => (
              <option key={h} value={h}>
                {t(`often.${h}`)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label={t("priceIn", { currency })} htmlFor="s-price">
          <Input id="s-price" name="priceExVat" inputMode="decimal" autoComplete="off" className="num text-right" disabled={pending} />
        </Field>
        {/* What is bought once does not renew. The day typed stays in the field, unsent, should they change their mind. */}
        <Field label={t("renewsAt")} htmlFor="s-renews" className={recurring ? undefined : "hidden"}>
          <Input
            id="s-renews"
            name="renewsAt"
            type="date"
            className="num"
            min={DAY_MIN}
            max={DAY_MAX}
            disabled={pending || !recurring}
            aria-describedby={invoicing ? "s-renews-hint" : undefined}
          />
        </Field>
        {invoicing ? (
          <p id="s-renews-hint" className={cn("col-span-2 text-xs text-muted-foreground sm:col-span-5", !recurring && "hidden")}>
            {t("renewsHint")}
          </p>
        ) : null}
        <div className="col-span-2 flex flex-wrap items-start gap-3 sm:col-span-5">
          <Disclosure label={t("more")} className="-ml-2.5 min-w-0 flex-1" contentClassName="ml-2.5">
            {/* The browser takes them to a field it refuses, and cannot in a closed fold: the press would do nothing. */}
            <div
              className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3"
              onInvalidCapture={(e) => e.currentTarget.closest("details")?.setAttribute("open", "")}
            >
              <Field label={t("currency")} htmlFor="s-currency">
                <NativeSelect id="s-currency" name="currency" value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={pending}>
                  {withCurrentOption(
                    currencies.map((c) => ({ value: c, label: c })),
                    currency,
                    currency,
                  ).map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("endsAt")} htmlFor="s-ends">
                <Input id="s-ends" name="endsAt" type="date" className="num" min={DAY_MIN} max={DAY_MAX} disabled={pending} />
              </Field>
              <Field label={t("project")} htmlFor="s-project" className="col-span-2 sm:col-span-1">
                <NativeSelect id="s-project" name="projectId" defaultValue="" disabled={pending}>
                  <option value="">{t("clientLevel")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {t("projectOption", { key: p.key, name: p.name })}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </div>
          </Disclosure>
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? t("adding") : t("add")}
          </Button>
        </div>
        {state && !state.ok ? <FormMessage state={state} className="col-span-2 text-xs sm:col-span-5" /> : null}
      </ActionForm>
    </Disclosure>
  );
}

"use client";

import { CoinsIcon, PlusIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

import { ActionForm } from "@/components/action-form";
import { JumpLink } from "@/components/jump-link";
import { DataTable, EmptyState, Field, FormMessage, RowActions, type RowAction } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HIDE_FROM } from "@/components/ui/table-rungs";
import { useFormAction } from "@/components/use-reach";
import { useRun } from "@/components/use-run";
import { AMOUNT_PATTERN } from "@/lib/amount";
import { dayText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { addDays, isIsoDate } from "@/lib/week";
import type { RateKind, RateScope } from "@/modules/time";

import { closeRateCardAction, createRateCardAction, repriceRateCardAction, setCostLayerAction } from "./actions";
import { metOn, type RateDays, type RateStanding } from "./rate-for";

/**
 * Rate cards as a list (UI.md §10.15.1) — one shape for /settings/rates
 * (BILL and COST) and for a client's Agreements tab (the SERVICE-scoped
 * BILL cards of that client). Every label is FORMATTED ON THE SERVER and
 * passed as a string: Intl in a client component is a hydration hazard
 * (PLAN.md §0 trap), and the row's verbs are the only reason this is a
 * client component at all.
 *
 * Rows are immutable (DATA_MODEL.md §6.15) but for their end, which can be
 * set and moved earlier, down to "it applies to no day" (slice 158): "close",
 * "take back", and "reprice", the audited correction of hours already logged.
 * All ask in place below the table — one mechanism, no modal (UI.md §5.9).
 */

export type RateCardRow = {
  id: string;
  kind: RateKind;
  scope: RateScope;
  /** Resolved on the server: member name, "KEY · Project", "Agreement · Client", or the workspace default. */
  appliesTo: string;
  /** Formatted "1 200,00 kr/h"; null when the amount is withheld (COST, not revealed). */
  rateLabel: string | null;
  fromLabel: string;
  /** Its last day, in words; null while it has no end. */
  lastDayLabel: string | null;
  /** Both in one, for where the two columns have no room. */
  daysLabel: string;
  /** ISO dates: between them its last day can be chosen. `lastDay` null while it has no end. */
  effectiveFrom: string;
  lastDay: string | null;
  standing: RateStanding;
};

type RowFormState = { kind: "close" | "takeBack" | "reprice"; id: string } | null;

export function RateCardTable({
  rows,
  canClose,
  canReprice,
  today,
  returnTo,
  scrollLabel,
  emptyTitle,
  emptyBody,
  add,
}: {
  rows: RateCardRow[];
  canClose: boolean;
  canReprice: boolean;
  /** The member's local date — default for the close and reprice pickers. */
  today: string;
  /** Where a step-up redirect lands again (the page that rendered this table). */
  returnTo: string;
  scrollLabel: string;
  emptyTitle: string;
  emptyBody: string;
  /** When the viewer may add a card: the empty state's verb (UI.md §5.8), which leads to the form. */
  add?: { readonly to: string; readonly label: string };
}) {
  const t = useTranslations("settings.rates");
  const tCommon = useTranslations("common");
  const { pending, run } = useRun();
  const [form, setForm] = useState<RowFormState>(null);
  const [date, setDate] = useState(today);
  // All of them to begin with. Each hour gets the rate of its own day either way, and "from
  // a date" starts on today, which leaves every hour logged before it as it was.
  const [mode, setMode] = useState<"FROM_DATE" | "ALL_UNBILLED">("ALL_UNBILLED");

  /** An end is only ever moved earlier: for one that has an end, the day before its last is the latest. */
  const latestEnd = (row: RateCardRow): string | undefined => (row.lastDay === null ? undefined : addDays(row.lastDay, -1));

  const openForm = (kind: NonNullable<RowFormState>["kind"], row: RateCardRow) => {
    const latest = latestEnd(row);
    // Today, or the nearest day it can end on.
    const upTo = latest !== undefined && latest < today ? latest : today;
    setDate(kind === "close" && row.effectiveFrom > upTo ? row.effectiveFrom : kind === "close" ? upTo : today);
    setMode("ALL_UNBILLED");
    setForm({ kind, id: row.id });
  };

  const submit = () => {
    if (!form) return;
    const { kind, id } = form;
    void run(
      async () => {
        if (kind === "close") return closeRateCardAction({ id, lastDay: date, returnTo });
        if (kind === "takeBack") return closeRateCardAction({ id, lastDay: null, returnTo });
        return repriceRateCardAction({ id, mode, ...(mode === "FROM_DATE" ? { fromDate: date } : {}), returnTo });
      },
      () => setForm(null),
    );
  };

  const actionsFor = (row: RateCardRow): RowAction[] => {
    const verb = (key: NonNullable<RowFormState>["kind"], label: string): RowAction => ({ key, label, onSelect: () => openForm(key, row) });
    return [
      ...(canClose && row.lastDay === null ? [verb("close", t("actions.close"))] : []),
      ...(canClose && row.lastDay !== null && row.lastDay > row.effectiveFrom ? [verb("close", t("actions.closeEarlier"))] : []),
      ...(canClose && row.standing !== "never" ? [verb("takeBack", t("actions.takeBack"))] : []),
      ...(canReprice ? [verb("reprice", t("actions.reprice"))] : []),
    ];
  };

  if (rows.length === 0) {
    return (
      <div className="px-4">
        {add ? (
          <EmptyState
            variant="empty"
            icon={CoinsIcon}
            title={emptyTitle}
            body={emptyBody}
            action={
              <Button asChild size="sm">
                <JumpLink to={add.to}>
                  <PlusIcon />
                  {add.label}
                </JumpLink>
              </Button>
            }
          />
        ) : (
          <p className="py-4 text-sm text-muted-foreground">{emptyTitle}</p>
        )}
      </div>
    );
  }

  const active = form ? rows.find((r) => r.id === form.id) : null;
  const words =
    !form || !active
      ? null
      : form.kind === "takeBack"
        ? { title: t("takeBackForm.title"), hint: t("takeBackForm.hint"), submit: t("takeBackForm.submit") }
        : form.kind === "reprice"
          ? {
              title: t("repriceForm.title"),
              hint: t(active.kind === "COST" ? "repriceForm.hintCost" : "repriceForm.hint"),
              submit: t("repriceForm.submit"),
            }
          : {
              title: t(active.lastDay === null ? "closeForm.title" : "closeForm.titleEarlier"),
              hint: t("closeForm.hint"),
              submit: t("closeForm.submit"),
            };

  return (
    <>
      <DataTable flush density="compact" scrollLabel={scrollLabel}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.appliesTo")}</TableHead>
              {/* `medium`, not `low`: on `/settings/rates`, a `form`-width page,
                  the card leaves this table a 670px box — below the `low` rung
                  (46rem), so a `low` Scope never rendered there at any width
                  (on a client's agreements page it did). Scope is the only place
                  a card's tier is said in words: a Member card and a
                  Member-on-project card read alike without it. */}
              <TableHead priority="medium">{t("columns.scope")}</TableHead>
              <TableHead className="text-right">{t("columns.rate")}</TableHead>
              <TableHead priority="medium" className="w-[13ch]">{t("columns.from")}</TableHead>
              <TableHead priority="medium" className="w-[13ch]">{t("columns.lastDay")}</TableHead>
              <TableHead pinned className="text-right">
                <span className="sr-only">{tCommon("actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const actions = actionsFor(row);
              return (
                <TableRow
                  key={row.id}
                  data-testid="rate-card-row"
                  data-open={row.lastDay === null ? "1" : "0"}
                  data-standing={row.standing}
                >
                  <TableCell
                    className={cn(
                      "w-full max-w-0 leading-4",
                      row.standing === "now" || row.standing === "later" ? "font-medium" : "text-muted-foreground",
                    )}
                  >
                    {/* The label column takes whatever width the fixed columns leave and truncates
                        there — `max-w-0` removes the cell's own min-content from the auto layout,
                        `w-full` hands it the remainder — so a long "Agreement · Client" label can
                        never push the row's verbs past the table's box (CI caught 2 px of exactly
                        that on the 720 px settings page; the phone case is the same rule). */}
                    <span className="block truncate" title={row.appliesTo}>
                      {row.appliesTo}
                    </span>
                    {/* Two rates for everyone are told apart by their days alone. */}
                    <span className={cn("block truncate text-2xs font-normal text-muted-foreground", HIDE_FROM.medium)}>
                      {row.daysLabel}
                    </span>
                  </TableCell>
                  <TableCell priority="medium">
                    <Badge variant="outline">{t(`scopes.${row.scope}`)}</Badge>
                  </TableCell>
                  <TableCell className="num text-right">
                    {row.rateLabel ?? (
                      <span className="text-muted-foreground">
                        <span aria-hidden="true">{"✦ "}</span>
                        {t("cost.hidden")}
                      </span>
                    )}
                  </TableCell>
                  <TableCell priority="medium" className="num text-muted-foreground">{row.fromLabel}</TableCell>
                  <TableCell priority="medium" className="num text-muted-foreground">
                    {row.lastDayLabel ?? <Badge variant="success">{t("open")}</Badge>}
                  </TableCell>
                  <TableCell pinned className="text-right">
                    {actions.length > 0 ? (
                      <RowActions label={tCommon("actionsFor", { name: row.appliesTo })} items={actions} />
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </DataTable>

      {form && active && words ? (
        <form
          role="group"
          aria-label={words.title}
          data-testid={`rate-card-${form.kind}-form`}
          className="flex flex-col gap-3 border-t border-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div>
            <p className="text-sm font-medium">
              {words.title}
              {" — "}
              <span className="font-normal text-muted-foreground">{active.appliesTo}</span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">{words.hint}</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {form.kind === "reprice" ? (
              <Field htmlFor="reprice-mode" label={t("repriceForm.mode")}>
                <NativeSelect
                  id="reprice-mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as "FROM_DATE" | "ALL_UNBILLED")}
                  className="w-auto"
                >
                  <option value="ALL_UNBILLED">{t("repriceForm.allUnbilled")}</option>
                  <option value="FROM_DATE">{t("repriceForm.fromDate")}</option>
                </NativeSelect>
              </Field>
            ) : null}
            {form.kind === "close" || (form.kind === "reprice" && mode === "FROM_DATE") ? (
              <Field htmlFor="row-form-date" label={form.kind === "close" ? t("closeForm.date") : t("repriceForm.date")}>
                <Input
                  id="row-form-date"
                  type="date"
                  value={date}
                  min={form.kind === "close" ? active.effectiveFrom : undefined}
                  max={form.kind === "close" ? latestEnd(active) : undefined}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  className="w-auto"
                />
              </Field>
            ) : null}
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" disabled={pending} data-testid="rate-card-row-form-submit">
                {words.submit}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setForm(null)} disabled={pending}>
                {tCommon("cancel")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </>
  );
}

export type ScopeOptions = {
  members: { id: string; name: string }[];
  /** `currency`: what the project is billed in — the currency its rate starts on. */
  projects: { id: string; label: string; currency: string | null }[];
  services: { id: string; label: string }[];
};

const BILL_SCOPES: readonly RateScope[] = ["TENANT", "SERVICE", "PROJECT", "PROJECT_MEMBER", "MEMBER"];
const COST_SCOPES: readonly RateScope[] = ["TENANT", "MEMBER"];

/**
 * "Add a rate", which is also "change a rate": it takes over on its first day
 * from the one that is there, and lasts until the next one begins. What it will
 * meet is said under the date, where the decision is made, and again in the
 * answer; nothing is asked, for there is only one way two rates for the same
 * thing can follow each other. Whoever may change logged hours can give them the
 * new rate in the same go, instead of having to know that a row's menu does it.
 */
export function CreateRateCardForm({
  kind,
  rates,
  options,
  currencies,
  defaultCurrency,
  today,
  returnTo,
  canReprice,
  fixedScope,
}: {
  kind: RateKind;
  /** Those of the same kind (`daysOf`): what a new one can meet. */
  rates: readonly RateDays[];
  options: ScopeOptions;
  currencies: readonly string[];
  defaultCurrency: string;
  today: string;
  returnTo: string;
  /** `time:reprice`: the tick that gives it to hours already logged. */
  canReprice: boolean;
  /** The Agreements tab pins SERVICE and offers only that client's agreements. */
  fixedScope?: RateScope;
}) {
  const t = useTranslations("settings.rates");
  const locale = useLocale();
  const [state, action, pending] = useFormAction(createRateCardAction);
  const scopes = fixedScope ? [fixedScope] : kind === "COST" ? COST_SCOPES : BILL_SCOPES;
  const [scope, setScope] = useState<RateScope>(scopes[0]!);
  const [alsoLogged, setAlsoLogged] = useState(false);
  const needsMember = scope === "MEMBER" || scope === "PROJECT_MEMBER";
  const needsProject = scope === "PROJECT" || scope === "PROJECT_MEMBER";
  const needsService = scope === "SERVICE";
  // A PROJECT'S RATE STARTS ON THE PROJECT'S CURRENCY (slice 141): the form
  // offered the workspace's, so a project billed in EUR got its rate in SEK
  // unless somebody looked. What it is billed in is said under the amount,
  // and the select stays free.
  const [projectId, setProjectId] = useState("");
  const [memberId, setMemberId] = useState("");
  const onlyService = options.services.length === 1 ? options.services[0]!.id : "";
  const [serviceId, setServiceId] = useState(onlyService);
  const [from, setFrom] = useState(today);
  const met = isIsoDate(from)
    ? metOn(
        from,
        {
          scope,
          memberId: needsMember ? memberId : null,
          projectId: needsProject ? projectId : null,
          serviceId: needsService ? serviceId : null,
        },
        rates,
      )
    : null;
  const meets = [
    met?.takesOver === "earlier" ? t("form.endsOther") : met?.takesOver === "sameDay" ? t("form.replacesOther") : null,
    met?.outlasts ? t("form.outlasts", { last: dayText(locale, met.outlasts) }) : null,
    met?.next ? t("form.lasts", { last: dayText(locale, addDays(met.next, -1)) }) : null,
    // Whoever has the tick below reads there what becomes of them.
    canReprice ? null : t("form.pinned"),
  ].filter((s) => s !== null);
  const billedIn = needsProject ? (options.projects.find((p) => p.id === projectId)?.currency ?? null) : null;
  const prefix = `rate-${kind.toLowerCase()}`;

  return (
    <ActionForm
      action={action}
      answer={state}
      saved="clear"
      onReset={() => {
        setScope(scopes[0]!);
        setProjectId("");
        setMemberId("");
        setServiceId(onlyService);
        setFrom(today);
        setAlsoLogged(false);
      }}
      className="flex flex-col gap-4"
      data-testid={`${prefix}-form`}
    >
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {scopes.length === 1 ? <input type="hidden" name="scope" value={scope} /> : null}
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        {/* One scope is no question. */}
        {scopes.length === 1 ? null : (
          <Field htmlFor={`${prefix}-scope`} label={t("form.scope")}>
            <NativeSelect
              id={`${prefix}-scope`}
              name="scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as RateScope)}
              disabled={pending}
            >
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {s === "TENANT" ? t("workspaceDefault") : t(`scopes.${s}`)}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        {needsMember ? (
          <Field htmlFor={`${prefix}-member`} label={t("form.member")} required>
            <NativeSelect
              id={`${prefix}-member`}
              name="memberId"
              required
              value={memberId}
              onChange={(e) => setMemberId(e.target.value)}
              disabled={pending}
            >
              <option value="" disabled>
                {"—"}
              </option>
              {options.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {needsProject ? (
          <Field htmlFor={`${prefix}-project`} label={t("form.project")} required>
            <NativeSelect
              id={`${prefix}-project`}
              name="projectId"
              required
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              disabled={pending}
            >
              <option value="" disabled>
                {"—"}
              </option>
              {options.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {needsService ? (
          <Field htmlFor={`${prefix}-service`} label={t("form.agreement")} required>
            <NativeSelect
              id={`${prefix}-service`}
              name="serviceId"
              required
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              disabled={pending}
            >
              <option value="" disabled>
                {"—"}
              </option>
              {options.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        <Field
          htmlFor={`${prefix}-amount`}
          label={t(kind === "COST" ? "form.cost" : "form.amount")}
          hint={billedIn ? t("form.projectCurrency", { currency: billedIn }) : undefined}
          required
        >
          <div className="flex gap-2">
            <Input
              id={`${prefix}-amount`}
              name="amount"
              type="text"
              inputMode="decimal"
              required
              pattern={AMOUNT_PATTERN}
              disabled={pending}
              className="num"
              data-testid={`${prefix}-amount`}
            />
            {/* Fixed, not auto: as a flex item the select shrank below "SEK". */}
            <NativeSelect
              // Another project, another currency to start on.
              key={billedIn ?? "workspace"}
              name="currency"
              defaultValue={billedIn && currencies.includes(billedIn) ? billedIn : defaultCurrency}
              disabled={pending}
              aria-label={t("form.currency")}
              className="w-24 shrink-0"
            >
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </NativeSelect>
          </div>
        </Field>
        <Field
          htmlFor={`${prefix}-from`}
          label={t("form.from")}
          hint={meets.length > 0 ? meets.join(" ") : undefined}
          required
        >
          <Input
            id={`${prefix}-from`}
            name="effectiveFrom"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            required
            disabled={pending}
            className="w-auto"
          />
        </Field>
      </div>
      {canReprice ? (
        <div className="flex items-start gap-2">
          <NativeCheckbox
            id={`${prefix}-logged`}
            name="alsoLogged"
            checked={alsoLogged}
            onChange={(e) => setAlsoLogged(e.target.checked)}
            disabled={pending}
            aria-describedby={`${prefix}-logged-hint`}
            className="mt-0.5"
          />
          <div className="flex min-w-0 flex-col">
            <Label htmlFor={`${prefix}-logged`} className="font-normal">
              {t("form.alsoLogged")}
            </Label>
            <span id={`${prefix}-logged-hint`} className="text-xs text-muted-foreground">
              {t(kind === "COST" ? "form.loggedCost" : "form.loggedBilled")}
            </span>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={pending} data-testid={`${prefix}-submit`}>
          {kind === "COST" ? <span aria-hidden="true">{"✦"}</span> : <PlusIcon />}
          {pending ? t("form.submitting") : t(kind === "COST" ? "cost.add" : "form.submit")}
        </Button>
        <FormMessage state={state} className="text-xs" />
      </div>
    </ActionForm>
  );
}

/**
 * The tenant's cost layer (finance.costRates.enabled, settings:edit):
 * off means cost and margin exist nowhere in the UI, whatever anyone's
 * permissions say. Neutral track on purpose (UI.md §10.2): the thumb's
 * position is the signal, not a brand stripe.
 */
export function CostLayerSwitch({ enabled, canEdit }: { enabled: boolean; canEdit: boolean }) {
  const t = useTranslations("settings.rates.cost");
  const { pending, run } = useRun();
  return (
    <div className="flex items-center gap-2">
      <Switch
        id="cost-layer"
        checked={enabled}
        disabled={!canEdit || pending}
        onCheckedChange={(next) => void run(() => setCostLayerAction({ enabled: next }))}
        aria-describedby="cost-layer-hint"
        className="data-checked:bg-(--tone-neutral-line)"
        data-testid="cost-layer-switch"
      />
      <Label htmlFor="cost-layer" className="font-normal">
        {enabled ? t("layerOn") : t("layerOff")}
      </Label>
    </div>
  );
}

"use client";

import { FileTextIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ActionForm } from "@/components/action-form";
import { DataTable, EmptyState, Field, FormMessage, RowActions, SectionCard, VisibilityBadge, type RowAction } from "@/components/semantic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { ReportSnapshotTable } from "@/components/time/report-snapshot";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormAction } from "@/components/use-reach";
import { useRun } from "@/components/use-run";
import { formatDurationSeconds, type DurationStyle } from "@/lib/format";
import type { FormResult } from "@/lib/server-actions";
import type { ReportSnapshot, ReportView } from "@/modules/time";

import { archiveReportAction, deleteReportAction, generateReportAction, publishReportAction, unpublishReportAction } from "../actions";

type ReportRow = Omit<ReportView, "generatedAt" | "publishedAt"> & { generatedAt: string; publishedAt: string | null };

/**
 * Reports list + generator + preview (D3). A published report wears the
 * two-token visibility badge; its snapshot never changes — unpublish
 * hides it, archive retires it, and a new period gets a new report.
 */
export function ReportsPanel({
  projectId,
  projectKey,
  reports,
  defaultPeriod,
  canPublish,
  locale,
  durationStyle,
}: {
  projectId: string;
  projectKey: string;
  reports: ReportRow[];
  defaultPeriod: { from: string; to: string };
  canPublish: boolean;
  locale: string;
  durationStyle: DurationStyle;
}) {
  const t = useTranslations("projects.time.reports");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [state, action, pending] = useFormAction((_previous: FormResult, fd: FormData) => generateReportAction(fd));
  const { run } = useRun();
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (state?.ok) {
      toast.success(state.message);
      router.refresh();
    }
  }, [state, router]);

  const fmt = (seconds: number) => formatDurationSeconds(locale, seconds, durationStyle);
  const open = reports.find((r) => r.id === openId) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <SectionCard title={t("generateTitle")} description={t("generateDescription")} size="sm">
        <ActionForm action={action} answer={state} saved="clear" className="grid grid-cols-2 items-end gap-3 md:grid-cols-6">
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="projectKey" value={projectKey} />
          <Field htmlFor="r-title" label={t("fields.title")} className="col-span-2">
            <Input
              id="r-title"
              name="title"
              required
              maxLength={200}
              placeholder={t("fields.titlePlaceholder")}
              disabled={pending}
            />
          </Field>
          <Field htmlFor="r-from" label={t("fields.from")}>
            <Input id="r-from" name="periodStart" type="date" defaultValue={defaultPeriod.from} required disabled={pending} />
          </Field>
          <Field htmlFor="r-to" label={t("fields.to")}>
            <Input id="r-to" name="periodEnd" type="date" defaultValue={defaultPeriod.to} required disabled={pending} />
          </Field>
          <Field htmlFor="r-group" label={t("fields.groupBy")}>
            <NativeSelect id="r-group" name="groupBy" defaultValue="DAY" disabled={pending}>
              {(["DAY", "WORK_ITEM", "EPIC", "SERVICE"] as const).map((g) => (
                <option key={g} value={g}>
                  {t(`groupBy.${g}`)}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex items-center gap-2">
              <NativeCheckbox name="includeAmounts" disabled={pending} />
              {t("fields.includeAmounts")}
            </label>
            <label className="flex items-center gap-2">
              <NativeCheckbox name="includeNonBillable" disabled={pending} />
              {t("fields.includeNonBillable")}
            </label>
          </div>
          <div className="col-span-2 flex items-center md:col-span-6">
            <FormMessage state={state?.ok ? null : state} />
            <Button type="submit" size="sm" disabled={pending} className="ml-auto">
              {t("generate")}
            </Button>
          </div>
        </ActionForm>
      </SectionCard>

      <SectionCard title={t("listTitle")} contentClassName="p-0">
        {reports.length === 0 ? (
          // The verb is the form above: no action of its own.
          <EmptyState variant="filtered" icon={FileTextIcon} title={t("empty.title")} body={t("empty.body")} className="py-8" />
        ) : (
          <DataTable flush scrollLabel={t("listTitle")}>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.title")}</TableHead>
                  <TableHead priority="medium">{t("columns.period")}</TableHead>
                  <TableHead priority="low">{t("columns.groupBy")}</TableHead>
                  <TableHead className="w-[10ch] text-right">{t("columns.hours")}</TableHead>
                  <TableHead>{t("columns.status")}</TableHead>
                  <TableHead pinned className="w-0 text-right">
                    <span className="sr-only">{tCommon("actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reports.map((r) => {
                  const items: RowAction[] = [
                    { key: "preview", label: t("actions.preview"), onSelect: () => setOpenId(r.id === openId ? null : r.id) },
                    ...(canPublish && r.status === "DRAFT"
                      ? [{ key: "publish", label: t("actions.publish"), tone: "danger" as const, confirm: t("actions.publishQuestion"), onSelect: () => run(() => publishReportAction(r.id, projectKey)) }]
                      : []),
                    ...(canPublish && r.status === "PUBLISHED" && r.visibility === "CLIENT_VISIBLE"
                      ? [{ key: "unpublish", label: t("actions.unpublish"), onSelect: () => run(() => unpublishReportAction(r.id, projectKey)) }]
                      : []),
                    ...(canPublish && r.status === "PUBLISHED" && r.visibility === "INTERNAL"
                      ? [{ key: "republish", label: t("actions.republish"), onSelect: () => run(() => publishReportAction(r.id, projectKey)) }]
                      : []),
                    ...(r.status !== "ARCHIVED"
                      ? [{ key: "archive", label: t("actions.archive"), onSelect: () => run(() => archiveReportAction(r.id, projectKey)) }]
                      : []),
                    ...(r.status === "DRAFT"
                      ? [{ key: "delete", label: t("actions.delete"), tone: "danger" as const, confirm: t("actions.deleteQuestion"), onSelect: () => run(() => deleteReportAction(r.id, projectKey)) }]
                      : []),
                  ];
                  return (
                    <TableRow key={r.id}>
                      <TableCell>
                        <button type="button" className="text-left hover:underline" onClick={() => setOpenId(r.id === openId ? null : r.id)}>
                          {r.title}
                        </button>
                      </TableCell>
                      <TableCell priority="medium" className="num text-muted-foreground">
                        {r.periodStart} – {r.periodEnd}
                      </TableCell>
                      <TableCell priority="low" className="text-muted-foreground">{t(`groupBy.${r.groupBy}`)}</TableCell>
                      <TableCell className="num text-right">{fmt(r.totalSeconds)}</TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-2">
                          <Badge variant="outline">{t(`status.${r.status}`)}</Badge>
                          {r.status === "PUBLISHED" ? <VisibilityBadge value={r.visibility} /> : null}
                        </span>
                      </TableCell>
                      <TableCell pinned className="text-right">
                        <RowActions label={tCommon("actionsFor", { name: r.title })} items={items} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </DataTable>
        )}
      </SectionCard>

      {open ? <SnapshotPreview report={open} fmt={fmt} locale={locale} /> : null}
    </div>
  );
}

/**
 * The preview draws the snapshot with `ReportSnapshotTable` — the very
 * component the PORTAL draws a published report with (the hours &
 * retainer slice), so the confirmation's "the client will see exactly
 * this snapshot" is a statement about one rendering, not two.
 */
function SnapshotPreview({ report, fmt, locale }: { report: ReportRow; fmt: (s: number) => string; locale: string }) {
  const t = useTranslations("projects.time.reports");
  const s = report.snapshot as ReportSnapshot;
  return (
    <SectionCard
      title={t("preview.title", { title: report.title })}
      description={t("preview.description", { from: s.period.start, to: s.period.end })}
      contentClassName="p-0"
    >
      <ReportSnapshotTable snapshot={s} fmt={fmt} locale={locale} scrollLabel={t("preview.title", { title: report.title })} />
    </SectionCard>
  );
}

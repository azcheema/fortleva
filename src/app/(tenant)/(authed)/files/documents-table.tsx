import { DownloadIcon, FileIcon, FileInputIcon, PackageIcon } from "lucide-react";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";

import { DownloadForm } from "@/components/download-form";
import { DataTable, StatusBadge, VisibilityBadge, visibilityRowCue } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SPOKEN_BELOW } from "@/components/ui/table-rungs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { DocumentListItem } from "@/documents/service";
import { bytesParts } from "@/lib/format";
import { TONE_CHIP } from "@/lib/tones";
import { cn } from "@/lib/utils";

import { downloadAction } from "./actions";
import { FileRowActions } from "./file-row-actions";
import { VisibilitySelect } from "./visibility-select";

/**
 * The one documents table (server component) shared by /files and the
 * client/project Files tabs.
 *
 * Visibility is SAFETY-CRITICAL here, so it is said three times over:
 * every row renders a chip (never absence) — the editable rows now
 * render the SAME chip, because `<VisibilitySelect>` is read-first —, a
 * client-visible row additionally carries the 2px warm left border from
 * visibilityRowCue(), and the table closes with a legend naming both
 * states in words. The row also emits data-visibility for E2E.
 *
 * The row's actions are one quiet ghost download icon plus a `⋯` menu
 * (`<FileRowActions>`); what the menu offers is decided here.
 * Deleting a stored file used to be a solid red button that acted on
 * the first click; it is now a danger menu item that asks the question
 * in the row before anything is destroyed.
 *
 * A FILE THE CLIENT SENT SAYS SO (slice 153): its own mark, and who sent it
 * where there is room.
 *
 * THE NAME COMES FIRST. What stands beside it is an icon and no more
 * (`SPOKEN_BELOW`) until the name has room for itself too: a deliverable's mark,
 * the clock of an open question. Pointing at one says it in words. The version an
 * answer is about is there at every width, when it is not the newest: a green tick
 * alone would say that the client has approved what they have never been shown.
 *
 * Sizes are split into value and unit so the digits right-align on
 * their own rail while "kB"/"MB" stays quiet beside them.
 */
export async function DocumentsTable({
  documents,
  returnTo,
  showPlace,
  canAddVersion,
  canDelete,
  canChangeVisibility,
  canRequestSignoff,
}: {
  documents: DocumentListItem[];
  returnTo: string;
  /** Whose each file is, for the one list that spans them all. */
  showPlace: boolean;
  /** `document:upload`, where something new may still be put on the client or the project. */
  canAddVersion: boolean;
  canDelete: boolean;
  canChangeVisibility: boolean;
  /**
   * `document:edit` (and, where the page knows it, the project's portal
   * switch): "Ask for approval" is offered on a shared DELIVERABLE with a
   * version, outside an open ask, and "Take the question back" while one is
   * open. REQUIRED, never defaulted — state a
   * shared component must reflect is a required prop (AGENTS.md), and
   * the tenant-wide Files page had silently lost the verb behind a
   * `= false` (code review). The service repeats every check.
   */
  canRequestSignoff: boolean;
}) {
  const t = await getTranslations("files");
  const tStates = await getTranslations("states");
  const tCommon = await getTranslations("common");
  const format = await getFormatter();
  const locale = await getLocale();
  // Whose a file is matters more than how large it is: where both are shown, the
  // others wait for one step more of width. `asked` and `kind` are the WORDS beside
  // the name, "Waiting for the client" and "Deliverable": 144 and 76px that never
  // shrink. They stood there from `medium` on, 49px out of the cell on the Files page
  // of an 882px window, and on a wider one they left the name no room (slice 155).
  // With these steps a name keeps 123px and more from a tablet up, 64px on a phone,
  // where the version a client answered about ("v1", not the newest) takes 16 of them.
  const rung = showPlace
    ? ({ size: "low", rest: "lower", asked: "lower", kind: "lowest" } as const)
    : ({ size: "medium", rest: "low", asked: "lower", kind: "lower" } as const);

  return (
    <div className="flex flex-col gap-2">
      <DataTable scrollLabel={t("tableLabel")}>
        <Table>
          <TableHeader>
            <TableRow>
              {/* EVERY COLUMN BUT THE NAME CARRIES ITS OWN WIDTH, which is
                  the other half of containing the name cell below and was
                  learnt the same day. Chromium hands a table's spare width
                  to the columns WITHOUT a specified one, in proportion to
                  their max-content — and a contained cell's max-content is
                  zero. So containment alone inverted the intent: at a
                  1134px box the filename took 166px while the visibility
                  badge, which has two possible values and needs neither,
                  took 370. These four widths are UNDER each column's own
                  min-content (the eyebrow face is 11px, so 18ch is ~99px
                  against a visibility column that cannot go below ~160),
                  so they never shrink anything and the safety-critical
                  badge cannot be squeezed by them — they only stop those
                  columns claiming slack, leaving the name as the sole
                  absorber. Measured (slice 154): 137px of name at a 356px
                  box; at 1166, 505 beside the place column and 679 without
                  it, where containment alone gave it 166.
                  NOT a pattern borrowed from `/clients`, which declares
                  five bare heads and deliberately lets the slack SPREAD
                  across all of them — that works there because its columns
                  are evenly sized. It cannot work here: one column holds a
                  two-value badge with a ~160px min-content and would take
                  the lot. `/projects` reaches the same end by a third
                  road again (`table-fixed`). Three tables, three answers,
                  each measured. */}
              <TableHead>{t("columns.name")}</TableHead>
              {showPlace ? (
                <TableHead priority="medium" className="w-[24ch]">
                  {t("columns.place")}
                </TableHead>
              ) : null}
              <TableHead className="w-[18ch]">{t("columns.visibility")}</TableHead>
              <TableHead priority={rung.size} className="w-[10ch] text-right">
                {t("columns.size")}
              </TableHead>
              <TableHead priority={rung.rest} className="w-[10ch] text-right">
                {t("columns.versions")}
              </TableHead>
              <TableHead priority={rung.rest} className="w-[14ch]">{t("columns.updated")}</TableHead>
              <TableHead pinned className="w-0 text-right">
                <span className="sr-only">{tCommon("actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {documents.map((d) => {
              const size = bytesParts(locale, d.sizeBytes);
              const download = t("downloadName", { name: d.name });
              // THE APPROVAL (Phase 3): the ask on a deliverable, and the menu
              // item that opens one. Offered on a shared DELIVERABLE with
              // a version, no open ask — and after "changes requested",
              // or after an approval of an OLDER version than the newest,
              // since the client is then owed a fresh look. The service
              // is the gate and repeats every check with the terms this
              // row cannot see — the version's COMMITTED status, the
              // portal switch (UI.md §3.1).
              const live = !d.archived;
              const mayAsk =
                canRequestSignoff && live && d.kind === "DELIVERABLE" && d.visibility === "CLIENT_VISIBLE";
              const offers = {
                version: canAddVersion && live,
                // With it, the question whether to ask about the new version too.
                versionAsk: mayAsk,
                signoff:
                  mayAsk &&
                  d.latestVersion > 0 &&
                  d.approvalStatus !== "PENDING" &&
                  !(d.approvalStatus === "APPROVED" && d.approvalVersionNumber === d.latestVersion),
                withdraw: canRequestSignoff && d.approvalStatus === "PENDING",
                delete: canDelete,
              };
              const from =
                d.sentBy === null
                  ? null
                  : d.sentBy.name === null
                    ? t("fromClient")
                    : t("from", { name: d.sentBy.name });
              const Mark = d.kind === "DELIVERABLE" ? PackageIcon : from === null ? FileIcon : FileInputIcon;
              const askedAbout =
                d.approvalVersionNumber !== null && d.approvalVersionNumber !== d.latestVersion
                  ? t("signoffVersion", { number: d.approvalVersionNumber })
                  : null;
              const answeredBy =
                d.approvalByName && d.approvalDecidedAt
                  ? t("signoffBy", {
                      name: d.approvalByName,
                      date: format.dateTime(d.approvalDecidedAt, { dateStyle: "medium" }),
                    })
                  : null;
              const approvalInFull = [tStates(`approvalStatus.${d.approvalStatus}`), askedAbout, answeredBy]
                .filter(Boolean)
                .join(" · ");
              const belongsTo = d.place?.project?.name ?? d.place?.client ?? null;
              const placeInFull = [d.place?.project?.name, d.place?.client].filter(Boolean).join(" · ");
              // The client's page lists what is on no project: for a project this member may not see, there is no page.
              const placeHref = d.place?.project
                ? `/projects/${d.place.project.key}/files`
                : d.projectId === null
                  ? `/clients/${d.clientId}/files`
                  : null;
              return (
                <TableRow
                  key={d.id}
                  data-visibility={d.visibility}
                  className={visibilityRowCue(d.visibility)}
                >
                  {/* THE NAME COLUMN IS THE ONE THAT YIELDS, by CONTAINMENT and
                      not by a cap: a max-width on a table CELL is a FLOOR in
                      Chromium, so `max-w-28` held this column at 112px however
                      little room was left, and the table scrolled (2026-09-20).
                      VISIBILITY IS NOT THE ONE TO CUT, though it is the widest:
                      it is safety-critical (UI.md §10.4), and a phone that cut
                      "Privat för teamet" short would be the exact failure this
                      product cannot have. At a 356px box it has 142px (150 in
                      Swedish) and the pinned actions 76, which leaves the name
                      column 137 (129): 98 (90) of them the name's own, where
                      the mark is all that stands beside it. That is why what
                      else there is to say is an icon there, or read out only
                      (`SPOKEN_BELOW`, slice 153): beside a chip and a badge in
                      words a name had no pixel left.
                      FIVE REM never binds on the three LIST pages: it stops a
                      filename vanishing if the other two ever grow. It does in
                      a task's side panel on a phone, whose box for this same
                      table is 263px: 80 + 142 + 76 = 298 cannot fit, so it scrolls
                      UNDER the pinned actions, the trade the pin exists to make
                      (UI.md §10.12). No test holds that one: the walk's
                      `project-item-peek` shows the EMPTY attachments. */}
                  <TableCell className="min-w-20">
                    <span className="flex w-full min-w-0 items-center gap-2 contain-inline-size">
                      {/* For a pointer alone: its words follow in the row. */}
                      <span
                        aria-hidden="true"
                        className="shrink-0"
                        title={d.kind === "DELIVERABLE" ? t("deliverable") : (from ?? undefined)}
                      >
                        <Mark className="size-3.5 text-muted-foreground" />
                      </span>
                      {/* Who sent it stands beside the name where both fit, and otherwise on a line
                          this box does not show, as the client does in the next column. */}
                      <span className="flex h-5 min-w-0 flex-wrap items-baseline gap-x-2 overflow-hidden">
                        <span className="max-w-full truncate font-medium" title={d.name}>
                          {d.name}
                        </span>
                        {from ? (
                          <span
                            data-slot="document-from"
                            className={cn("max-w-full truncate text-xs leading-5 text-muted-foreground", SPOKEN_BELOW.medium)}
                            title={from}
                          >
                            {from}
                          </span>
                        ) : null}
                      </span>
                      {/* A DELIVERABLE is marked where the member reads the
                          row (Phase 3, the portal files slice): it is the
                          one kind a member chooses, it puts the file first
                          on the client's list and on their timeline, and a
                          table that showed no difference would leave the
                          choice invisible after the upload. The chip, not a
                          column: two kinds at most, and the name column is
                          the one that yields. */}
                      {d.kind === "DELIVERABLE" ? (
                        <span
                          data-slot="document-kind"
                          data-value={d.kind}
                          className={cn(
                            "inline-flex h-5 shrink-0 items-center rounded-full px-2 text-2xs whitespace-nowrap",
                            TONE_CHIP.brand,
                            SPOKEN_BELOW[rung.kind],
                          )}
                        >
                          {t("deliverable")}
                        </span>
                      ) : null}
                      {/* THE ASK'S STATE, beside the deliverable chip: the
                          approval badge, and the version it concerns when
                          that is not the newest one — an approval stands on
                          the bytes the client saw (DATA_MODEL §6.8). */}
                      {d.approvalStatus !== "NOT_REQUESTED" ? (
                        <span
                          data-slot="document-signoff"
                          data-status={d.approvalStatus}
                          className="inline-flex shrink-0 items-center gap-1"
                          title={approvalInFull}
                        >
                          <StatusBadge
                            domain="approvalStatus"
                            value={d.approvalStatus}
                            labelClassName={SPOKEN_BELOW[rung.asked]}
                          />
                          {askedAbout ? <span className="num text-2xs text-muted-foreground">{askedAbout}</span> : null}
                        </span>
                      ) : null}
                    </span>
                    {/* The prefix outside the quotation: only the client's
                        own words are quoted. */}
                    {d.approvalNote ? (
                      <span className="mt-0.5 block text-xs whitespace-pre-wrap text-muted-foreground">
                        {t("clientNote")} <q>{d.approvalNote}</q>
                      </span>
                    ) : null}
                  </TableCell>
                  {showPlace ? (
                    <TableCell priority="medium">
                      {d.place && belongsTo !== null ? (
                        // THE CLIENT STANDS BESIDE THE PROJECT WHERE BOTH FIT, and otherwise wraps onto a
                        // line this box does not show: sharing the first one it was an "E…" of 25px (slice
                        // 155). It is still read out, and pointing at the cell says both. The padding is
                        // the room of the link's focus ring, which the box would cut off.
                        <span
                          data-slot="document-place"
                          title={placeInFull}
                          className="-m-1 flex h-7 flex-wrap items-baseline gap-x-1.5 gap-y-1 overflow-hidden p-1 contain-inline-size"
                        >
                          {placeHref === null ? (
                            <span className="max-w-full truncate">{belongsTo}</span>
                          ) : (
                            <Link
                              href={placeHref}
                              className="max-w-full truncate rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            >
                              {belongsTo}
                            </Link>
                          )}
                          {d.place.project && d.place.client !== null ? (
                            <span className="max-w-full truncate text-xs text-muted-foreground">{d.place.client}</span>
                          ) : null}
                        </span>
                      ) : (
                        // Not the workspace's own, whose name this member may not see: said, or it would look like one.
                        <span className="text-muted-foreground">{d.place ? t("someClient") : "—"}</span>
                      )}
                    </TableCell>
                  ) : null}
                  <TableCell>
                    {canChangeVisibility && d.clientId ? (
                      <VisibilitySelect
                        documentId={d.id}
                        value={d.visibility}
                        version={d.latestVersion}
                        returnTo={returnTo}
                      />
                    ) : (
                      <VisibilityBadge value={d.visibility} />
                    )}
                  </TableCell>
                  <TableCell priority={rung.size} className="num text-right whitespace-nowrap">
                    {size.value}
                    <span className="ml-1 text-muted-foreground">{size.unit}</span>
                  </TableCell>
                  <TableCell priority={rung.rest} className="num text-right">
                    {d.versionCount}
                  </TableCell>
                  <TableCell priority={rung.rest} className="num text-muted-foreground">
                    {format.dateTime(d.updatedAt, { dateStyle: "medium" })}
                  </TableCell>
                  <TableCell pinned>
                    <FileRowActions
                      file={{
                        id: d.id,
                        name: d.name,
                        visibility: d.visibility,
                        latestVersion: d.latestVersion,
                        approvalStatus: d.approvalStatus,
                        approvalVersionNumber: d.approvalVersionNumber,
                        approvalDecidedAt: d.approvalDecidedAt,
                      }}
                      offers={offers}
                      returnTo={returnTo}
                      // A real form, so a press made before the page's script
                      // ran still works.
                      download={<DownloadButton id={d.id} returnTo={returnTo} label={download} />}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </DataTable>
      {/* The legend is part of the safety system, not decoration: it names
          both states in words, next to the exact chips the rows wear. It
          sits OUTSIDE the table's hairline — inside it, at cell padding,
          it read as a malformed third row. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <VisibilityBadge value="INTERNAL" size="sm" />
          {t("legend.internal")}
        </span>
        <span className="inline-flex items-center gap-2">
          <VisibilityBadge value="CLIENT_VISIBLE" size="sm" />
          {t("legend.clientVisible")}
        </span>
      </div>
    </div>
  );
}

/** The row's one everyday verb: a 28px ghost icon whose tooltip is its label. */
function DownloadButton({ id, returnTo, label }: { id: string; returnTo: string; label: string }) {
  return (
    <DownloadForm action={downloadAction} says="toast">
      <input type="hidden" name="documentId" value={id} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="submit" variant="ghost" size="icon-sm" aria-label={label}>
            <DownloadIcon />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </DownloadForm>
  );
}

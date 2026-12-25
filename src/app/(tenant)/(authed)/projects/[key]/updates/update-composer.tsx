"use client";

import type { Editor } from "@tiptap/react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { StartsAgain, useDrawnAgain, useKeepUnsaved, useKeptText, type KeptText } from "@/components/kept-text";
import { InlineConfirm, SectionCard, StatusIcon, VisibilityBadge } from "@/components/semantic";
import { Field } from "@/components/semantic/field";
import { UpdateView } from "@/components/updates/update-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeCheckbox } from "@/components/ui/native-checkbox";
import { useReach } from "@/components/use-reach";
import { useWholeDate } from "@/components/use-whole-date";
import { PROJECT_HEALTHS, STATUS_MAP, type ProjectHealth } from "@/lib/enum-map";
import { stopsAtBadDate } from "@/lib/half-date";
import { isStoredText } from "@/lib/rich-text/stored";
import { sameContent } from "@/lib/same-content";
import { TONE_CHIP } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { MAX_TITLE_LENGTH } from "@/lib/work-view/model";
import type { ComposerContext } from "@/modules/work/updates";
import {
  UPDATE_METRIC_GROUPS,
  UPDATE_SECTIONS_MAX,
  UPDATE_TITLE_MAX,
  bulletListOf,
  sharedDoneLines,
  type UpdateBody,
  type UpdateMetricGroup,
  type UpdateMetricsInclude,
} from "@/modules/work/update-body";
import { bodyOfFrame, layoutFrame } from "@/modules/work/update-layout";
import type { PortalSnapshot } from "@/modules/work/update-snapshot";

import {
  composerContextAction,
  discardUpdateDraftAction,
  privateNamedAction,
  publishUpdateAction,
  saveUpdateDraftAction,
  scheduleUpdateAction,
} from "./actions";
import { PublishDialog, type PublishLater } from "./publish-dialog";
import { isBlank, SectionEditor } from "./section-editor";

/**
 * THE COMPOSER (PLAN Phase 3: "health picker, sections with default
 * template, 'changes since last update' pull-in panel, metrics card
 * with include toggles, live portal preview").
 *
 * STATE LIVES HERE, SAVES ARE EXPLICIT. Five editors on one page would
 * autosave over each other; a status post is written in one sitting and
 * saved with a button, like a report. The preview on the right is
 * `UpdateView` — the portal's own component — fed from this state, so
 * what the author sees is what the client will read, apart from the
 * numbers' freezing at publish.
 *
 * THE HEADINGS ARE THE PROJECT'S LAYOUT (slice 105, founder decision C73):
 * the composer lays the draft out under the layout's headings in its order
 * (`layoutFrame`), then under any heading the draft holds that the layout
 * does not — so a draft never loses text when the layout changes. A heading
 * of the workspace's own is shown with its title and saved as a CUSTOM
 * section; a heading left empty is never saved, so it never reaches the
 * client. The frame is fixed for the life of the page: re-asking the server
 * for new dates never re-lays a draft out under someone's cursor.
 *
 * THE NUMBERS FOLLOW THE DATES. The metrics card and the pull-in panel
 * both cover the window publish will use (`metricsWindowFor`); when the
 * author changes a date the composer re-asks the server, which is the
 * one place that rule is written.
 *
 * LEAVING THE PAGE LOSES NOTHING (`useKeptText`): what is unsaved waits in this
 * tab's memory and is here on the next visit, under a line that says so. That
 * covers the first save of a new update too, which moves to the draft's own
 * address and so builds the editors again: what was typed meanwhile comes with.
 *
 * A SAVE WRITES THE WHOLE DRAFT, so only over the version this page holds. Saved
 * by a colleague since, it is refused: the page starts again from theirs, with
 * what was typed here on offer above it.
 */

/** What each heading holds, by the frame's slot id (a fixed key, or `custom-<n>`). */
type SectionDocs = Readonly<Record<string, unknown>>;

export type ComposerDraft = {
  readonly id: string | null;
  /** The version the page read (ISO), or null for a new one. */
  readonly updatedAt: string | null;
  readonly health: ProjectHealth;
  readonly title: string | null;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly body: UpdateBody;
};

/** Everything the row may not have yet. */
type Unsaved = Omit<ComposerDraft, "id" | "updatedAt">;

/** The row it saves to, and the version last read or written. A new update's first save gives it both. */
type Row = Pick<ComposerDraft, "id" | "updatedAt">;

/** A title as it is stored: blank is none. */
const titleOf = (typed: string): string | null => (typed.trim() === "" ? null : typed.trim());

/** Whether the row already holds all of it: the answer was lost, not the save. */
const isStored = (words: Unsaved, stored: Unsaved): boolean => {
  const sections = (of: Unsaved) => of.body.sections.map(({ key, title }) => ({ key, title }));
  const around = (of: Unsaved) => ({ ...of, title: titleOf(of.title ?? ""), body: { ...of.body, sections: sections(of) } });
  return (
    sameContent(around(words), around(stored)) &&
    words.body.sections.every((s, i) => isStoredText(s.body, stored.body.sections[i]?.body))
  );
};

const withInclude = (metrics: PortalSnapshot, include: UpdateMetricsInclude): PortalSnapshot => {
  const out: Record<string, unknown> = { ...metrics };
  for (const group of UPDATE_METRIC_GROUPS) if (!include[group]) delete out[group];
  return out as PortalSnapshot;
};

type ComposerProps = {
  projectId: string;
  projectKey: string;
  draft: ComposerDraft;
  context: ComposerContext;
  /**
   * Scheduling (slice 135, C112): the zone and today the dialog's day and
   * hour are read in — the page's `resolveTimeZone`, the same zone the server
   * will read them in. Offered when the context says the member may publish.
   */
  schedule: { readonly timeZone: string; readonly today: string };
};

export function UpdateComposer(props: ComposerProps) {
  return <StartsAgain field="update-title">{(again) => <OpenDraft {...props} again={again} />}</StartsAgain>;
}

function OpenDraft(props: ComposerProps & { again: () => void }) {
  const { id, updatedAt, ...stored } = props.draft;
  const [row, setRow] = useState<Row>({ id, updatedAt });
  const kept = useKeptText<Unsaved>(
    row.id === null ? `update/new/${props.projectId}` : `update/${row.id}`,
    row.updatedAt,
    (words) => isStored(words, stored),
  );
  useDrawnAgain(kept, (putBack) => {
    if (!putBack && row.id === id) setRow({ id, updatedAt });
  });
  return (
    <>
      {kept.notice}
      <Composer key={kept.turn} {...props} row={row} onRow={setRow} kept={kept} />
    </>
  );
}

function Composer({
  projectId,
  projectKey,
  draft,
  context: initialContext,
  schedule,
  row,
  onRow,
  kept,
  again,
}: ComposerProps & { row: Row; onRow: (row: Row) => void; kept: KeptText<Unsaved>; again: () => void }) {
  const t = useTranslations("projects.updates.composer");
  const tPublish = useTranslations("projects.updates.publish");
  const format = useFormatter();
  const tSections = useTranslations("updates.sections");
  const tHealth = useTranslations("states.projectHealth");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const reach = useReach();
  const [pending, start] = useTransition();

  const id = row.id;
  // What was left here unsaved, or the draft as the page read it.
  const [from] = useState<Unsaved>(() => kept.words ?? draft);
  const [health, setHealth] = useState<ProjectHealth>(from.health);
  const [title, setTitle] = useState(from.title ?? "");
  const [periodStart, setPeriodStart] = useState(from.periodStart ?? "");
  const [periodEnd, setPeriodEnd] = useState(from.periodEnd ?? "");
  // The frame, once (see the header): the project's layout, then what the
  // draft holds beyond it.
  const [frame] = useState(() => layoutFrame(initialContext.layout, from.body));
  const slots = frame.slots;
  const [docs, setDocs] = useState<SectionDocs>(frame.docs);
  const [include, setInclude] = useState<UpdateMetricsInclude>(from.body.metrics.include);
  const [context, setContext] = useState(initialContext);
  // Edits counted, and the count the last save SENT: an edit made while a save
  // is on its way is still unsaved when it lands.
  const [edits, setEdits] = useState(kept.words === null ? 0 : 1);
  const [savedEdits, setSavedEdits] = useState(0);
  const touch = useCallback(() => setEdits((n) => n + 1), []);
  const edited = edits !== savedEdits;
  // A NEW update that opened pre-filled (C70 (d)) holds text nobody has saved
  // yet, so it says "unsaved" from the start — but it is not the author's, so
  // it is not kept: the next new update is filled in afresh.
  const dirty = edited || (id === null && draft.body.sections.length > 0);
  const [publishing, setPublishing] = useState(false);
  // Work the post NAMES that only the team can see — asked of the server as
  // the publish dialog opens (slice 102's reviews: every new update now opens
  // pre-filled, and a draft can sit while a task turns private).
  const [privateNamed, setPrivateNamed] = useState<readonly string[]>([]);
  const [checking, setChecking] = useState(false);
  const checkSeq = useRef(0);
  const editors = useRef<Record<string, Editor | null>>({});
  const boxRef = useRef<HTMLDivElement>(null);
  const starts = useWholeDate(periodStart);
  const ends = useWholeDate(periodEnd);

  const period = { periodStart: periodStart || null, periodEnd: periodEnd || null };
  const body = bodyOfFrame(slots, docs, include);
  const words: Unsaved = {
    health,
    title,
    periodStart: starts.whole || null,
    periodEnd: ends.whole || null,
    body,
  };
  useKeepUnsaved(kept, edited ? words : null, row.updatedAt);

  // Re-ask the server when the window is not the one the context was read
  // for — the page read it for the draft's own dates.
  const contextFor = useRef(`${draft.periodStart ?? ""}|${draft.periodEnd ?? ""}`);
  useEffect(() => {
    const wanted = `${periodStart}|${periodEnd}`;
    if (contextFor.current === wanted) return;
    let cancelled = false;
    void reach(() => composerContextAction({ projectId, projectKey, ...period, excludeId: id })).then(
      (r) => {
        if (cancelled || !r.ok) return;
        contextFor.current = wanted;
        setContext(r.value);
      },
      () => undefined, // Next's redirect: the page is already leaving.
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the window is the two dates
  }, [periodStart, periodEnd]);

  const onSection = useCallback((slotId: string) => (doc: unknown | null) => {
    setDocs((prev) => ({ ...prev, [slotId]: doc }));
    touch();
  }, [touch]);
  const onEditor = useCallback((slotId: string) => (editor: Editor | null) => {
    editors.current[slotId] = editor;
  }, []);

  const input = () => ({
    projectId,
    projectKey,
    id,
    seen: row.updatedAt,
    health,
    title: titleOf(title),
    ...period,
    body,
  });

  /**
   * Save the draft; resolves with its id and the `updatedAt` the WRITE
   * returned — the version Publish and Schedule then bind to, so a save by
   * somebody else in between is refused rather than published or scheduled
   * unseen (slice 135's security review).
   */
  const save = (): Promise<{ id: string; updatedAt: string } | null> =>
    new Promise((resolve) => {
      // More headings with text than a post holds — reachable only when a
      // draft keeps headings its layout has since dropped (the design
      // review's L7): said plainly, rather than the server's "invalid input".
      if (body.sections.length > UPDATE_SECTIONS_MAX) {
        toast.error(t("tooManySections", { max: UPDATE_SECTIONS_MAX }));
        resolve(null);
        return;
      }
      start(async () => {
        const r = await reach(() => saveUpdateDraftAction(input()));
        if (!r.ok) {
          toast.error(r.message || t("failed"));
          if (r.code === "CHANGED_SINCE_OPENED") again();
          resolve(null);
          return;
        }
        // Said here too, for a page left while the save was on its way.
        kept.landed(words, r.value.updatedAt);
        onRow(r.value);
        setSavedEdits(edits);
        resolve(r.value);
      });
    });

  const onSaveDraft = () => {
    if (pending || stopsAtBadDate(boxRef.current)) return;
    void save().then((saved) => {
      if (saved) {
        toast.success(t("saved"));
        if (!id) router.replace(`/projects/${projectKey}/updates/${saved.id}`);
        else router.refresh();
      }
    });
  };

  const onPublish = async (visibility: "INTERNAL" | "CLIENT_VISIBLE", later: PublishLater | null) => {
    const saved = await save();
    if (!saved) return;
    if (later) {
      // Slice 135 (C112): scheduled, not published — the page then shows it
      // locked, with Unschedule.
      start(async () => {
        const r = await reach(() =>
          scheduleUpdateAction({
            projectKey,
            id: saved.id,
            visibility,
            ...later,
            expectedUpdatedAt: saved.updatedAt,
          }),
        );
        if (!r.ok) {
          toast.error(r.message || t("failed"));
          return;
        }
        setPublishing(false);
        // The hour as STORED, on the member's clock — on a spring-forward
        // day a 02:00 that does not exist is 03:00, and the toast says so.
        const at = new Date(r.value.scheduledFor);
        const zone = { timeZone: schedule.timeZone } as const;
        const day = format.dateTime(at, { weekday: "short", day: "numeric", month: "short", ...zone });
        const hour = format.dateTime(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...zone });
        toast.success(tPublish("scheduledToast", { day, hour }));
        router.replace(`/projects/${projectKey}/updates/${saved.id}`);
        router.refresh();
      });
      return;
    }
    start(async () => {
      const r = await reach(() =>
        publishUpdateAction({
          projectKey,
          id: saved.id,
          visibility,
          expectedUpdatedAt: saved.updatedAt,
        }),
      );
      if (!r.ok) {
        toast.error(r.message || t("failed"));
        return;
      }
      setPublishing(false);
      const { seq } = r.value;
      toast.success(
        r.value.visibility === "INTERNAL"
          ? tPublish("publishedInternal", { seq })
          : r.value.portalEnabled
            ? tPublish("publishedVisible", { seq })
            : tPublish("publishedPortalOff", { seq }),
      );
      router.replace(`/projects/${projectKey}/updates/${saved.id}`);
      router.refresh();
    });
  };

  const onDiscard = () => {
    if (!id) {
      // Given up, so not kept — and outside the transition, which would hold
      // this back until the page has gone.
      setSavedEdits(edits);
      router.push(`/projects/${projectKey}/updates`);
      return;
    }
    start(async () => {
      const r = await reach(() => discardUpdateDraftAction({ projectKey, id }));
      if (!r.ok) {
        toast.error(r.message || t("failed"));
        return;
      }
      setSavedEdits(edits);
      toast.success(t("discarded"));
      router.push(`/projects/${projectKey}/updates`);
      router.refresh();
    });
  };

  // The post's lines — the title and every section's — sent to the server,
  // which answers with the PRIVATE work of the project they name, as it
  // stands now (`privateWorkNamed`). The dialog opens AT ONCE — the Publish
  // button is never disabled under the focus (that drops focus to <body>,
  // the re-check's medium) — and its Confirm waits for the answer, which
  // lands in a `role="status"` callout. Advisory: a failed ask shows no
  // warning rather than blocking a publish. Lines the server would not look
  // at (blank, or longer than any title) are not sent, so one long paragraph
  // can never get the whole ask refused.
  const openPublish = () => {
    if (pending || stopsAtBadDate(boxRef.current)) return;
    const lines = [
      title,
      // The workspace's own headings that carry text are lines of the post
      // too (the design review's nit) — an admin may have named one after work.
      ...body.sections.flatMap((s) => (s.key === "CUSTOM" && s.title ? [s.title] : [])),
      ...Object.values(editors.current).flatMap((e) => (e ? e.getText({ blockSeparator: "\n" }).split("\n") : [])),
    ]
      .map((l) => l.trim())
      // A title's length plus room for a leading task key ("ACME-1234 ").
      .filter((l) => l.length > 0 && l.length <= MAX_TITLE_LENGTH + 16)
      .slice(0, 500);
    const seq = ++checkSeq.current;
    setPrivateNamed([]);
    setChecking(true);
    setPublishing(true);
    // A check that hangs must not hold Publish: after 8 s it counts as no answer.
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000));
    void Promise.race([privateNamedAction({ projectId, projectKey, lines }).catch(() => null), timeout])
      .then((r) => {
        if (seq !== checkSeq.current) return;
        setPrivateNamed(r && r.ok ? r.value : []);
        setChecking(false);
      });
  };

  const addToDone = (all: readonly string[]) => {
    const editor = editors.current.DONE;
    if (!editor) return;
    // A line already in the section — the pre-fill's (C70 (d)) or an earlier
    // press — is not added twice.
    const present = new Set(
      editor
        .getText({ blockSeparator: "\n" })
        .split("\n")
        .map((l) => l.trim()),
    );
    const lines = all.filter((l) => !present.has(l.trim()));
    if (lines.length === 0) return;
    const list = bulletListOf(lines);
    if (isBlank(editor)) editor.commands.setContent({ type: "doc", content: [list] }, { emitUpdate: true });
    else editor.chain().focus("end").insertContent(list).run();
  };

  const hoursOff = context.project.hoursSharingMode === "NONE";
  const preview = {
    seq: null,
    health,
    title: titleOf(title),
    periodStart: periodStart ? new Date(`${periodStart}T00:00:00Z`) : null,
    periodEnd: periodEnd ? new Date(`${periodEnd}T00:00:00Z`) : null,
    publishedAt: null,
    body,
    metrics: withInclude(context.metrics, include),
    editNote: null,
  };
  const changes = context.changes;
  const nothingChanged =
    changes.doneItems.length === 0 &&
    changes.milestonesHit.length === 0 &&
    changes.versionsShipped.length === 0 &&
    changes.requestsReceived.length === 0;

  return (
    <div ref={boxRef} className="grid grid-cols-1 gap-6 xl:grid-cols-5" data-testid="update-composer">
      <div className="flex flex-col gap-4 xl:col-span-3">
        <SectionCard title={id ? t("editTitle") : t("title")}>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <p id="update-health-label" className="text-sm font-medium text-foreground">
                {t("health")}
              </p>
              <div role="radiogroup" aria-labelledby="update-health-label" className="flex flex-wrap gap-1.5">
                {PROJECT_HEALTHS.map((value) => {
                  const spec = STATUS_MAP.projectHealth[value];
                  const selected = health === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-testid={`health-${value}`}
                      onClick={() => {
                        setHealth(value);
                        touch();
                      }}
                      className={cn(
                        "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                        selected
                          ? cn("border-transparent font-medium", TONE_CHIP[spec.tone])
                          : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <StatusIcon name={spec.icon} className="size-3 shrink-0" />
                      {tHealth(value)}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">{t("healthHint")}</p>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <Field htmlFor="update-title" label={t("titleLabel")} className="md:col-span-2">
                <Input
                  id="update-title"
                  value={title}
                  maxLength={UPDATE_TITLE_MAX}
                  placeholder={t("titlePlaceholder")}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    touch();
                  }}
                />
              </Field>
              <Field htmlFor="update-from" label={t("periodFrom")}>
                <Input
                  id="update-from"
                  type="date"
                  value={periodStart}
                  max={periodEnd || undefined}
                  onChange={(e) => {
                    setPeriodStart(e.target.value);
                    starts.look(e.target);
                    touch();
                  }}
                  onBlur={(e) => starts.look(e.target)}
                />
              </Field>
              <Field htmlFor="update-to" label={t("periodTo")} hint={t("periodHint")}>
                <Input
                  id="update-to"
                  type="date"
                  value={periodEnd}
                  min={periodStart || undefined}
                  onChange={(e) => {
                    setPeriodEnd(e.target.value);
                    ends.look(e.target);
                    touch();
                  }}
                  onBlur={(e) => ends.look(e.target)}
                />
              </Field>
            </div>
          </div>
        </SectionCard>

        <SectionCard title={t("sections")}>
          <div className="flex flex-col gap-5">
            {slots.map((slot) => {
              // A fixed heading is titled in the reader's language; one of
              // the workspace's own carries its title, and a generic hint —
              // the writing hints stay Fortleva's own (C73 (d)).
              const heading = slot.key === "CUSTOM" ? (slot.title ?? "") : tSections(slot.key);
              const placeholder = slot.key === "CUSTOM" ? t("placeholders.CUSTOM") : t(`placeholders.${slot.key}`);
              return (
                <div key={slot.id} className="flex flex-col gap-1.5">
                  <label htmlFor={`update-section-${slot.id}`} className="text-sm font-medium text-foreground">
                    {heading}
                  </label>
                  <SectionEditor
                    id={`update-section-${slot.id}`}
                    initialDoc={docs[slot.id] ?? null}
                    placeholder={placeholder}
                    ariaLabel={t("sectionEditor", { section: heading })}
                    toolbarLabel={t("toolbar", { section: heading })}
                    onChange={onSection(slot.id)}
                    onEditor={onEditor(slot.id)}
                    testId={`update-section-${slot.id}`}
                  />
                </div>
              );
            })}
          </div>
        </SectionCard>

        <SectionCard title={t("metricsTitle")} description={t("metricsHint")} size="sm">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
              {UPDATE_METRIC_GROUPS.map((group: UpdateMetricGroup) => (
                <label key={group} className="flex items-center gap-2">
                  <NativeCheckbox
                    checked={include[group]}
                    disabled={group === "hours" && hoursOff}
                    onChange={(e) => {
                      setInclude({ ...include, [group]: e.target.checked });
                      touch();
                    }}
                    data-testid={`include-${group}`}
                  />
                  {t(`include.${group}`)}
                </label>
              ))}
            </div>
            {hoursOff ? <p className="text-xs text-muted-foreground">{t("hoursOff")}</p> : null}
          </div>
        </SectionCard>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <InlineConfirm
              label={t("discard")}
              question={t("discardQuestion")}
              onConfirm={onDiscard}
              pending={pending}
              variant="ghost"
              tone="danger"
            />
            {dirty ? <span className="text-xs text-muted-foreground">{t("unsaved")}</span> : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onSaveDraft} aria-disabled={pending} data-testid="save-draft">
              {t("saveDraft")}
            </Button>
            <Button type="button" size="sm" onClick={openPublish} aria-disabled={pending} data-testid="open-publish">
              {t("publish")}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-4 xl:col-span-2">
        <SectionCard title={t("changesTitle")} description={t("changesHint")} size="sm">
          {nothingChanged ? (
            <p className="text-sm text-muted-foreground">{t("changesEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-3 text-sm">
              {changes.doneItems.length > 0 ? (
                <ChangeGroup
                  heading={t("changesDone")}
                  rows={changes.doneItems.map((i) => ({
                    id: i.id,
                    text: `${i.key} ${i.title}`,
                    // Inserted by its TITLE: the portal never shows the
                    // agency's task numbers (slice 102), and a title line is
                    // what the publish dialog's private-work check matches.
                    insert: i.title,
                    visibility: i.visibility,
                  }))}
                  addLabel={(text) => t("addLine", { title: text })}
                  onAdd={(text) => addToDone([text])}
                />
              ) : null}
              {changes.milestonesHit.length > 0 ? (
                <ChangeGroup
                  heading={t("changesMilestones")}
                  rows={changes.milestonesHit.map((m) => ({ id: m.id, text: m.name, visibility: m.visibility }))}
                  addLabel={(text) => t("addLine", { title: text })}
                  onAdd={(text) => addToDone([text])}
                />
              ) : null}
              {changes.versionsShipped.length > 0 ? (
                <ChangeGroup
                  heading={t("changesVersions")}
                  rows={changes.versionsShipped.map((v) => ({
                    id: v.id,
                    text: v.title ? `${v.version} — ${v.title}` : v.version,
                    visibility: "CLIENT_VISIBLE" as const,
                  }))}
                  addLabel={(text) => t("addLine", { title: text })}
                  onAdd={(text) => addToDone([text])}
                />
              ) : null}
              {changes.requestsReceived.length > 0 ? (
                <ChangeGroup
                  heading={t("changesRequests")}
                  rows={changes.requestsReceived.map((r) => ({ id: r.id, text: `${r.key} ${r.title}`, visibility: null }))}
                  addLabel={null}
                  onAdd={null}
                />
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => addToDone(sharedDoneLines(changes, context.project.shows))}
              >
                {t("addAllShared")}
              </Button>
            </div>
          )}
        </SectionCard>

        <SectionCard title={t("previewTitle")} description={t("previewHint")}>
          <div data-testid="update-preview">
            <UpdateView update={preview} />
          </div>
        </SectionCard>
      </div>

      {publishing ? (
        <PublishDialog
          open
          portalEnabled={context.project.portalEnabled}
          privateNamed={privateNamed}
          checking={checking}
          busy={pending}
          canSchedule={context.canPublish}
          timeZone={schedule.timeZone}
          today={schedule.today}
          onCancel={() => setPublishing(false)}
          onConfirm={(visibility, later) => void onPublish(visibility, later)}
        />
      ) : null}
      <span className="sr-only" aria-live="polite">
        {pending ? tCommon("loading") : ""}
      </span>
    </div>
  );
}

function ChangeGroup({
  heading,
  rows,
  addLabel,
  onAdd,
}: {
  heading: string;
  rows: readonly { id: string; text: string; insert?: string; visibility: "INTERNAL" | "CLIENT_VISIBLE" | null }[];
  addLabel: ((text: string) => string) | null;
  onAdd: ((text: string) => void) | null;
}) {
  const tCommon = useTranslations("common");
  return (
    <div className="flex flex-col gap-1">
      <p className="eyebrow text-muted-foreground">{heading}</p>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{row.text}</span>
              {row.visibility === "INTERNAL" ? <VisibilityBadge value="INTERNAL" size="sm" /> : null}
            </span>
            {onAdd && addLabel ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={addLabel(row.text)}
                onClick={() => onAdd(row.insert ?? row.text)}
              >
                {tCommon("add")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

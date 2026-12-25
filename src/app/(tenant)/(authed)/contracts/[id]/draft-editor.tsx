"use client";

import { FileTextIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ContractBodyEditor } from "@/components/contracts/contract-body-editor";
import { StartsAgain, useDrawnAgain, useKeepUnsaved, useKeptText, type KeptText } from "@/components/kept-text";
import { Callout, SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useReach } from "@/components/use-reach";
import { useWholeDate } from "@/components/use-whole-date";
import { stopsAtBadDate } from "@/lib/half-date";
import { isStoredText } from "@/lib/rich-text/stored";
import type { FillInKey, SignerOption } from "@/modules/contracts";

import { saveContractDraftAction } from "../actions";
import { SendDialog } from "./send-dialog";

type Fields = {
  readonly title: string;
  readonly signerContactId: string;
  readonly language: "sv" | "en";
  readonly startsOn: string;
  readonly endsOn: string;
};

/** The plain text of a ProseMirror document — for the "is the signer named?" check only. */
function textOf(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const n = node as { text?: unknown; content?: unknown };
  if (typeof n.text === "string") return n.text;
  return Array.isArray(n.content) ? n.content.map(textOf).join(" ") : "";
}

/**
 * A CONTRACT DRAFT'S EDITOR (Phase 4 slice 112; C84). The details — title, who
 * signs for the client (the client's main contacts in the portal only), the
 * language of its PDF and mails, its start and end dates — and its text, saved
 * together by **Save**: only what changed is sent, and the service writes and
 * audits only what changed. Controlled fields called from a click (React 19's
 * form reset). The fill-ins still in the text are named above it; the signer's
 * name missing from the text is a warning (C84 (e) fills it once, at start).
 *
 * NEVER REMOUNTED BY A SAVE (the code review's medium): the page does not key
 * this on the row's `updated_at`, and a save moves the "saved" baseline here,
 * so text typed while a save is in flight stays — and stays unsaved, because
 * the body's baseline is a VERSION counted per edit: a save clears the dirty
 * mark only if no edit came after the snapshot it sent. Guarded on the action
 * itself (`saving`), not on a transition that would stay pending while the
 * revalidated page re-renders (AGENTS.md).
 *
 * LEAVING THE PAGE LOSES NOTHING (`useKeptText`): what is unsaved waits in this
 * tab's memory and is here on the next visit, under a line that says so.
 *
 * ONE VERSION, THE ONE ON THE SCREEN (`base`): as the page first read it, then
 * each save's own answer. A refresh brings a colleague's newer row and this
 * editor goes on showing the older: so Save and Send both say which version
 * they are about, the server refuses any other, and the page then starts again
 * from the one that is stored — before anybody signs a text, or sends it to a
 * person, they have not looked at.
 */
type EditorProps = {
  contractId: string;
  /** The version the page read (ISO). */
  updatedAt: string;
  initial: Fields;
  /** What the row holds, when it differs from what the form starts with (a signer who is no longer a contact). */
  stored: Fields;
  initialBody: unknown;
  initialRemaining: readonly FillInKey[];
  signers: readonly SignerOption[];
  /** The signer the draft names, when they are no longer among `signers` (can't sign, or gone). */
  signer: { readonly id: string; readonly name: string; readonly canSign: boolean } | null;
  canEdit: boolean;
  /** Slice 112b: Send for signature, for a holder of `contract:send`. */
  canSend: boolean;
};

/**
 * What the member changed and the row may not have: ONLY that. Put back over a
 * version a colleague has saved since, a field nobody here touched — the
 * signer, the end date — stays the colleague's. `doc` is null while the text
 * itself is as saved.
 */
type Unsaved = { readonly fields: Partial<Fields>; readonly doc: { readonly body: unknown } | null };

/** Whether the list of signers shows that person. A pick nobody can make any more is nothing to put back. */
const isListed = ({ signers, signer }: Pick<EditorProps, "signers" | "signer">, id: string): boolean =>
  id === "" || id === signer?.id || signers.some((s) => s.id === id);

export function DraftEditor(props: EditorProps) {
  return <StartsAgain field="contract-title">{(again) => <OpenDraft {...props} again={again} />}</StartsAgain>;
}

function OpenDraft(props: EditorProps & { again: () => void }) {
  const [base, setBase] = useState(props.updatedAt);
  const kept = useKeptText<Unsaved>(
    `contract/${props.contractId}`,
    base,
    ({ fields, doc }) =>
      (Object.keys(fields) as (keyof Fields)[]).every(
        (k) => fields[k]?.trim() === props.stored[k] || (k === "signerContactId" && !isListed(props, fields[k] ?? "")),
      ) &&
      (doc === null || isStoredText(doc.body, props.initialBody)),
  );
  // Put back, the words cover what is new on the page, or stand beside what was
  // there before the last save: the older of the two, and the next save asks.
  useDrawnAgain(kept, (putBack) => setBase(putBack && base < props.updatedAt ? base : props.updatedAt));
  return (
    <>
      {props.canEdit ? kept.notice : null}
      <Editor key={kept.turn} {...props} base={base} onBase={setBase} kept={kept} />
    </>
  );
}

function Editor({
  contractId,
  base,
  onBase,
  initial,
  stored,
  initialBody,
  initialRemaining,
  signers,
  signer,
  canEdit,
  canSend,
  kept,
  again,
}: EditorProps & { base: string; onBase: (base: string) => void; kept: KeptText<Unsaved>; again: () => void }) {
  const t = useTranslations("contracts.draft");
  const tFill = useTranslations("contracts.fillIns");
  const reach = useReach();
  const [restored] = useState(() => {
    if (!canEdit || kept.words === null) return null;
    // A signer nobody can choose any more is left out: the list would show
    // "none", and the save would be refused for a person it does not show.
    const { signerContactId: picked, ...fields } = kept.words.fields;
    return isListed({ signers, signer }, picked ?? "") ? kept.words : { ...kept.words, fields };
  });
  const [saved, setSaved] = useState<Fields>(stored);
  // What the form showed before anybody typed in it, then what each save sent.
  // Not `saved`: a signer who is gone is out of the form and still on the row.
  const [untouched, setUntouched] = useState<Fields>(initial);
  const [fields, setFields] = useState<Fields>({ ...initial, ...restored?.fields });
  const [body, setBody] = useState<unknown>(restored?.doc ? restored.doc.body : initialBody);
  // Edits counted; `savedVersion` is the count the last successful save sent.
  const [bodyVersion, setBodyVersion] = useState(restored?.doc ? 1 : 0);
  const [savedVersion, setSavedVersion] = useState(0);
  const [remaining, setRemaining] = useState<readonly FillInKey[]>(initialRemaining);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const starts = useWholeDate(fields.startsOn);
  const ends = useWholeDate(fields.endsOn);
  // No longer, once an answer to the notice has put another editor in its place.
  const shownRef = useRef(false);
  useLayoutEffect(() => {
    shownRef.current = true;
    return () => {
      shownRef.current = false;
    };
  }, []);

  const changed = (Object.keys(fields) as (keyof Fields)[]).filter((k) => fields[k] !== saved[k]);
  const bodyDirty = bodyVersion !== savedVersion;
  const dirty = changed.length > 0 || bodyDirty;
  const typed = Object.fromEntries(
    Object.entries({ ...fields, startsOn: starts.whole, endsOn: ends.whole }).filter(
      ([k, v]) => v !== untouched[k as keyof Fields],
    ),
  ) as Partial<Fields>;
  const words: Unsaved = { fields: typed, doc: bodyDirty ? { body } : null };
  useKeepUnsaved(kept, bodyDirty || Object.keys(typed).length > 0 ? words : null, base);
  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => setFields((f) => ({ ...f, [key]: value }));

  const save = async () => {
    if (savingRef.current || !dirty || stopsAtBadDate(boxRef.current)) return;
    const patch: Record<string, unknown> = {};
    for (const key of changed) patch[key] = fields[key] === "" ? null : fields[key];
    if (bodyDirty) patch["body"] = body;
    const sentFields = fields;
    const sentVersion = bodyVersion;
    savingRef.current = true;
    setSaving(true);
    try {
      const r = await reach(() => saveContractDraftAction(contractId, base, patch));
      if (!r.ok) {
        toast.error(r.message);
        if (r.code === "CHANGED_SINCE_OPENED") again();
        return;
      }
      // `moved`: an earlier save, never answered, had stored all of it — in a
      // row that may hold more by now than this screen shows. What is typed
      // here still stands over the older version, and is asked about.
      const now = r.value.moved ? base : r.value.updatedAt;
      // Said here too, for a page left while the save was on its way.
      kept.landed(words, now);
      setSaved(sentFields);
      setUntouched(sentFields);
      setSavedVersion(sentVersion);
      setRemaining(r.value.remaining);
      // The one in its place shows the page's text and not this. It goes on
      // naming that version, so its next save or send is asked about.
      if (shownRef.current) onBase(now);
      // The action revalidates the page; no refresh here.
      toast.success(t("saved"));
      if (r.value.moved) again();
    } catch {
      // Next's redirect: the page is already leaving.
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const chosen = signers.find((s) => s.id === fields.signerContactId) ?? null;
  // What the send needs, as the page can tell (the service and the database
  // check again): saved, a signer who can sign, some text, no fill-in left.
  const readyToSend = !dirty && chosen !== null && body !== null && remaining.length === 0;
  const namedInText = chosen === null || textOf(body).includes(chosen.name);
  const signerElsewhere = signer !== null && !signers.some((s) => s.id === signer.id) && fields.signerContactId === signer.id;

  return (
    <div ref={boxRef} className="flex flex-col gap-4" data-testid="contract-draft-editor">
      <SectionCard title={t("details")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <Label htmlFor="contract-title">{t("title")}</Label>
            <Input
              id="contract-title"
              value={fields.title}
              maxLength={200}
              readOnly={!canEdit}
              onChange={(e) => set("title", e.target.value)}
              data-testid="contract-title"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="contract-signer">{t("signer")}</Label>
            <NativeSelect
              id="contract-signer"
              value={fields.signerContactId}
              disabled={!canEdit}
              onChange={(e) => set("signerContactId", e.target.value)}
              data-testid="contract-signer"
            >
              <option value="">{t("noSigner")}</option>
              {signerElsewhere ? <option value={signer!.id}>{signer!.name}</option> : null}
              {signers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">{t("signerHint")}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="contract-language">{t("language")}</Label>
            <NativeSelect
              id="contract-language"
              value={fields.language}
              disabled={!canEdit}
              onChange={(e) => set("language", e.target.value === "en" ? "en" : "sv")}
              data-testid="contract-language"
            >
              <option value="sv">{t("languages.sv")}</option>
              <option value="en">{t("languages.en")}</option>
            </NativeSelect>
            <p className="text-xs text-muted-foreground">{t("languageHint")}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="contract-starts">{t("startsOn")}</Label>
            <Input
              id="contract-starts"
              type="date"
              value={fields.startsOn}
              readOnly={!canEdit}
              onChange={(e) => {
                set("startsOn", e.target.value);
                starts.look(e.target);
              }}
              onBlur={(e) => starts.look(e.target)}
              data-testid="contract-starts"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="contract-ends">{t("endsOn")}</Label>
            <Input
              id="contract-ends"
              type="date"
              value={fields.endsOn}
              readOnly={!canEdit}
              onChange={(e) => {
                set("endsOn", e.target.value);
                ends.look(e.target);
              }}
              onBlur={(e) => ends.look(e.target)}
              data-testid="contract-ends"
            />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">{t("datesHint")}</p>
        </div>
      </SectionCard>

      {signerElsewhere ? (
        <Callout tone="caution" title={t("signerCannotSign", { name: signer!.name })}>
          {t("signerHint")}
        </Callout>
      ) : null}
      {remaining.length > 0 ? (
        <div data-testid="contract-remaining">
          <Callout tone="caution" title={t("remainingTitle")}>
            {t("remainingBody", { keys: remaining.map((k) => tFill(`keys.${k}`)).join(", ") })}
          </Callout>
        </div>
      ) : null}
      {!namedInText ? (
        <div data-testid="contract-signer-not-named">
          <Callout tone="caution" title={t("signerNotInText", { name: chosen!.name })} />
        </div>
      ) : null}

      <SectionCard title={t("text")}>
        <ContractBodyEditor
          id="contract-body"
          initialDoc={restored?.doc ? restored.doc.body : initialBody}
          placeholder={t("textPlaceholder")}
          ariaLabel={t("text")}
          fillIns={false}
          readOnly={!canEdit}
          testId="contract-body"
          onChange={(doc) => {
            setBody(doc);
            setBodyVersion((v) => v + 1);
          }}
        />
      </SectionCard>

      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <Button type="button" onClick={() => void save()} aria-disabled={saving || !dirty} data-testid="contract-save">
            {t("save")}
          </Button>
        ) : null}
        <Button asChild variant="outline">
          <a href={`/contracts/${contractId}/preview`} data-testid="contract-preview">
            <FileTextIcon aria-hidden="true" />
            {t("preview")}
          </a>
        </Button>
        {dirty ? (
          <span className="text-xs text-muted-foreground" data-testid="contract-unsaved">
            {t("unsaved")}
          </span>
        ) : null}
        {canSend ? (
          readyToSend ? (
            <SendDialog contractId={contractId} seen={base} title={saved.title} signerName={chosen!.name} onChanged={again} />
          ) : (
            <span className="text-xs text-muted-foreground" data-testid="contract-not-ready">
              {t("toSend")}
            </span>
          )
        ) : null}
      </div>
    </div>
  );
}

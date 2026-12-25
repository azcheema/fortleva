"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { ContractBodyEditor } from "@/components/contracts/contract-body-editor";
import { StartsAgain, useDrawnAgain, useKeepUnsaved, useKeptText, type KeptText } from "@/components/kept-text";
import { SectionCard } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReach } from "@/components/use-reach";
import { isStoredText } from "@/lib/rich-text/stored";

import { saveContractTemplateAction } from "./actions";

/**
 * A CONTRACT TEMPLATE'S EDITOR (Phase 4 slice 112; C84 (e), (g)) — its name and
 * its text, with Insert fill-in. One button: Create (a new template, which then
 * opens) or Save. A save warns, as a caution toast, of any fill-in split by
 * formatting — it would never be filled in (the design review's item 14).
 *
 * LEAVING THE PAGE LOSES NOTHING (`useKeptText`): what is unsaved waits in this
 * tab's memory and is here on the next visit, under a line that says so. That
 * covers Create too, which moves to the template's own address and so builds
 * the editor again: what was typed meanwhile comes with. Saved by somebody else
 * since it was opened, a Save is refused, and the page starts again from theirs
 * with what was typed here on offer above it.
 */
type EditorProps = {
  templateId: string | null;
  /** The version the page read (ISO), or null for a new one. */
  updatedAt: string | null;
  initialName: string;
  initialBody: unknown;
};

type Unsaved = { readonly name: string; readonly body: unknown };

/** The template it saves to, and the version last read or written. Create gives a new one both. */
type Row = { readonly id: string | null; readonly updatedAt: string | null };

/** Where its unsaved words wait. */
const nameOf = (id: string | null) => `contract-template/${id ?? "new"}`;

export function TemplateEditor(props: EditorProps) {
  return <StartsAgain field="template-name">{(again) => <OpenTemplate {...props} again={again} />}</StartsAgain>;
}

function OpenTemplate(props: EditorProps & { again: () => void }) {
  const [row, setRow] = useState<Row>({ id: props.templateId, updatedAt: props.updatedAt });
  const kept = useKeptText<Unsaved>(
    nameOf(row.id),
    row.updatedAt,
    (words) => words.name.trim() === props.initialName && isStoredText(words.body, props.initialBody),
  );
  useDrawnAgain(kept, (putBack) => {
    if (!putBack && row.id === props.templateId) setRow({ ...row, updatedAt: props.updatedAt });
  });
  return (
    <div className="flex flex-col gap-4">
      {kept.notice}
      <Editor key={kept.turn} {...props} base={row.updatedAt} onRow={setRow} kept={kept} />
    </div>
  );
}

function Editor({
  templateId,
  initialName,
  initialBody,
  base,
  onRow,
  kept,
  again,
}: EditorProps & { base: string | null; onRow: (row: Row) => void; kept: KeptText<Unsaved>; again: () => void }) {
  const t = useTranslations("contracts.templates");
  const tFill = useTranslations("contracts.fillIns");
  const router = useRouter();
  const reach = useReach();
  const [from] = useState<Unsaved>(() => kept.words ?? { name: initialName, body: initialBody });
  const [name, setName] = useState(from.name);
  const [body, setBody] = useState<unknown>(from.body);
  // Edits counted, and the count the last save SENT.
  const [edits, setEdits] = useState(kept.words === null ? 0 : 1);
  const [savedEdits, setSavedEdits] = useState(0);
  const words: Unsaved = { name, body };
  useKeepUnsaved(kept, edits !== savedEdits ? words : null, base);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // Guarded on the action, not a transition (AGENTS.md); never remounted by a
  // save, so what is typed meanwhile stays in the editor (the code review's medium).
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    // A created template's editor is LEAVING (to its own address): it stays
    // "saving" until it is gone, or a second click in the navigation's window
    // would post a second create and be refused as a taken name (the fix
    // re-check's low).
    let leaving = false;
    try {
      const r = await reach(() =>
        saveContractTemplateAction(templateId === null ? null : { id: templateId, updatedAt: base }, words),
      );
      if (!r.ok) {
        toast.error(r.message);
        if (r.code === "CHANGED_SINCE_OPENED") again();
        return;
      }
      const updatedAt = r.value.updatedAt.toISOString();
      // Said here too, for a page left while the save was on its way.
      kept.landed(words, updatedAt, nameOf(r.value.id));
      onRow({ id: r.value.id, updatedAt });
      setSavedEdits(edits);
      if (r.value.splitFillIns.length > 0) {
        toast.warning(tFill("split", { keys: r.value.splitFillIns.map((k) => tFill(`keys.${k}`)).join(", ") }));
      } else {
        toast.success(templateId === null ? t("created") : t("saved"));
      }
      if (templateId === null) {
        leaving = true;
        router.push(`/settings/contracts/${r.value.id}`);
      }
    } catch {
      // Next's redirect: the page is already leaving.
    } finally {
      if (!leaving) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="contract-template-editor">
      <SectionCard>
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor="template-name">{t("name")}</Label>
          <Input
            id="template-name"
            value={name}
            maxLength={120}
            placeholder={t("namePlaceholder")}
            onChange={(e) => {
              setName(e.target.value);
              setEdits((n) => n + 1);
            }}
            data-testid="template-name"
          />
        </div>
      </SectionCard>
      <SectionCard title={t("text")}>
        <ContractBodyEditor
          id="template-body"
          initialDoc={from.body}
          placeholder={t("textPlaceholder")}
          ariaLabel={t("text")}
          fillIns
          testId="template-body"
          onChange={(doc) => {
            setBody(doc);
            setEdits((n) => n + 1);
          }}
        />
      </SectionCard>
      <div>
        <Button type="button" onClick={() => void save()} aria-disabled={saving} data-testid="template-save">
          {templateId === null ? t("create") : t("save")}
        </Button>
      </div>
    </div>
  );
}

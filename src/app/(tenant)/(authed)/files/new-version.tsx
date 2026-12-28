"use client";

import { UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Callout, FileDropField } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useFocusReturn } from "@/components/ui/use-focus-return";
import { useReach } from "@/components/use-reach";
import { MAX_UPLOAD_BYTES } from "@/documents/allowlist";
import type { DocumentListItem } from "@/documents/service";
import { chosenFileFrom, truncateFileName, type ChosenFile } from "@/lib/file-field";
import { pick } from "@/lib/files-to-send";
import { putFile, sha256Hex } from "@/lib/send-file";

import { addVersionAction, presignUploadAction } from "./actions";

/** One file of the table, as far as its menu and this dialog need it: what the member has before them. */
export type FileOnPage = Pick<
  DocumentListItem,
  "id" | "name" | "visibility" | "latestVersion" | "approvalStatus" | "approvalVersionNumber" | "approvalDecidedAt"
>;

type Going = { readonly step: "preparing" | "uploading" | "finishing"; readonly share: number };

/**
 * A NEW VERSION OF A FILE THAT IS ALREADY THERE (slice 153). Until now a changed
 * offer or design could only be uploaded as another file beside the old one, and the
 * client had both to choose from.
 *
 * It says who gets it before it goes: on a file the client can open, a version is in
 * front of them the moment it is there. An open question about the version before is
 * taken back with it, so the member is offered to ask again in the same go.
 *
 * WHILE IT GOES UP nothing here closes the dialog but Stop, which holds the focus: a
 * large file takes minutes, a disabled button gives the focus back to the page
 * behind, and there every letter is a shortcut.
 */
export function NewVersionDialog({
  file,
  mayAsk,
  returnTo,
  onClose,
}: {
  file: FileOnPage;
  mayAsk: boolean;
  returnTo: string;
  onClose: () => void;
}) {
  const t = useTranslations("files");
  const tPicked = useTranslations("common.files");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const reach = useReach();
  const focusReturn = useFocusReturn();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const underway = useRef<AbortController | null>(null);
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const [ask, setAsk] = useState(
    mayAsk && (file.approvalStatus === "PENDING" || file.approvalStatus === "CHANGES_REQUESTED"),
  );
  const [going, setGoing] = useState<Going | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const busy = going !== null;
  const number = file.latestVersion + 1;

  useEffect(() => () => underway.current?.abort(), []);

  // A reload or a closed tab ends it without a word: asked about first.
  useEffect(() => {
    if (!busy) return;
    const hold = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [busy]);

  /** The three steps of every upload. Answers with what is to be said here when it did not go through. */
  const send = async (picked: File, stop: AbortSignal): Promise<string | null> => {
    const [no] = pick([], [picked]).refused;
    if (no) {
      return tPicked(`refused.${no.why}`, { name: truncateFileName(no.name), mb: MAX_UPLOAD_BYTES / (1024 * 1024) });
    }
    let sha256: string;
    try {
      sha256 = await sha256Hex(picked);
    } catch {
      return tPicked("unreadable");
    }
    const door = await reach(() =>
      presignUploadAction(
        { name: picked.name, contentType: picked.type, sizeBytes: picked.size, sha256 },
        { returnTo },
      ),
    );
    if (!door.ok) return door.message;
    setGoing({ step: "uploading", share: 0 });
    const arrived = await putFile({ url: door.value.uploadUrl, headers: door.value.headers }, picked, {
      stop,
      onShare: (share) => setGoing({ step: "uploading", share }),
    });
    if (!arrived) return tPicked("notThrough");
    setGoing({ step: "finishing", share: 1 });
    const added = await reach(() =>
      addVersionAction({
        documentId: file.id,
        fileObjectId: door.value.fileObjectId,
        seen: {
          visibility: file.visibility,
          version: file.latestVersion,
          answeredAt: file.approvalDecidedAt,
          asked: file.approvalStatus === "PENDING",
        },
        // No longer theirs to ask (the file was made private meanwhile), it is not asked.
        ask: mayAsk && ask,
        returnTo,
      }),
    );
    if (!added.ok) {
      if ("unreached" in added) return added.message;
      // The page is drawn again after it: the file may be gone, and this dialog with its row.
      toast.error(added.message);
      return null;
    }
    toast.success(t("newVersion.done", { number: added.value.versionNumber, name: added.value.name }));
    if (added.value.caution !== null) toast.warning(added.value.caution);
    onClose();
    router.refresh();
    return null;
  };

  const press = async () => {
    const picked = input.current?.files?.[0];
    if (!picked || underway.current !== null) return;
    const stop = new AbortController();
    underway.current = stop;
    stopButton.current?.focus();
    setRefusal(null);
    setGoing({ step: "preparing", share: 0 });
    // Only Next's own redirect comes out of there: the page is already on its way.
    const no = await send(picked, stop.signal).catch(() => null);
    underway.current = null;
    setGoing(null);
    if (!stop.signal.aborted) setRefusal(no);
  };

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent
        {...focusReturn}
        showCloseButton={!busy}
        className="max-h-svh overflow-y-auto sm:max-w-lg"
        data-testid="new-version"
      >
        <DialogHeader>
          <DialogTitle>{t("newVersion.title")}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {t("newVersion.description", { number, name: file.name })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void press();
          }}
        >
          <FileDropField
            id={inputId}
            name="file"
            label={t("upload.file")}
            hint={t("upload.dropHint")}
            draggingHint={t("upload.dropNow")}
            chooseLabel={t("upload.choose")}
            chosen={chosen}
            onChange={(files) => {
              setChosen(chosenFileFrom(files));
              setRefusal(null);
            }}
            inputRef={input}
            required
            disabled={busy}
            progress={
              going
                ? {
                    value: Math.round(going.share * 100),
                    max: 100,
                    label: t("upload.progressLabel"),
                    // While the bytes go, the share of them says more than the step.
                    valueText: going.step === "uploading" ? undefined : t(`upload.${going.step}`),
                  }
                : undefined
            }
          />

          {file.approvalStatus === "PENDING" ? (
            <p className="text-sm text-muted-foreground">
              {t("newVersion.asked", { number: file.approvalVersionNumber ?? file.latestVersion })}
            </p>
          ) : null}
          {mayAsk ? (
            <Label className="flex items-center gap-2 text-sm">
              <Checkbox checked={ask} onCheckedChange={(v) => setAsk(v === true)} disabled={busy} />
              {t("newVersion.ask")}
            </Label>
          ) : null}
          {file.visibility === "CLIENT_VISIBLE" ? (
            <Callout tone="caution">{t("newVersion.shared")}</Callout>
          ) : (
            <Callout tone="info">{t("newVersion.private")}</Callout>
          )}

          {refusal !== null ? (
            <Callout tone="danger" role="alert">
              {refusal}
            </Callout>
          ) : null}
          <DialogFooter>
            <Button
              ref={stopButton}
              type="button"
              variant="ghost"
              // Its last step cannot be stopped, and is over in a moment.
              aria-disabled={going?.step === "finishing" || undefined}
              onClick={() => {
                if (!busy) onClose();
                else if (going?.step !== "finishing") underway.current?.abort();
              }}
            >
              {busy ? tPicked("stop") : tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              <UploadIcon />
              {going ? t(`upload.${going.step}`) : t("newVersion.submit", { number })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

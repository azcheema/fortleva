"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { ActionForm } from "@/components/action-form";
import { FilesToSend, sendsFiles, useFilesToSend, useRefusedFiles } from "@/components/files-to-send";
import { useKeepUnsaved, useKeptText } from "@/components/kept-text";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useFormAction, useReach } from "@/components/use-reach";
import type { PortalProjectOption } from "@/projects/portal";

import { startUploadAction } from "../../actions";
import { sendFilesAction } from "./actions";
import { NO_PROJECT, startingProject } from "./which-project";

/**
 * What the files are for, and the files (slice 153). The picker's first choice is no
 * project at all: a logo belongs to the company. On the way and on a refusal the
 * form stands as the client left it; on a yes the action has already taken them to
 * the files page, where the new ones are.
 *
 * Left by a link with files in it, the list waits (`useFilesToSend`), and so does the
 * project they were for: without it they would go to the company at the next press.
 * Whoever comes back from a project's page has just said which one they mean
 * (`startingProject`).
 */
export function SendFilesForm({
  projects,
  about,
}: {
  projects: readonly PortalProjectOption[];
  /** The project whose page they came from, as the address names it, or "". */
  about: string;
}) {
  const t = useTranslations("portal.files.send");
  const reach = useReach();
  const files = useFilesToSend("files/send", (file) => reach(() => startUploadAction(file)));
  const kept = useKeptText<string>("files/send/project");
  const [start] = useState(() => startingProject(about, kept.words, projects));
  const [projectId, setProjectId] = useState(start);
  const none = files.list.length === 0;
  useKeepUnsaved(kept, none ? null : projectId, null);
  const [state, action, pending] = useFormAction(sendFilesAction, () => {
    files.clear();
    kept.drop();
  });
  useRefusedFiles(files, state);
  const off = pending || files.busy;

  return (
    <ActionForm
      action={action}
      answer={state}
      saved="keep"
      before={sendsFiles(files)}
      onSubmit={(e) => {
        if (off || none) e.preventDefault();
      }}
      className="flex flex-col gap-4"
      data-slot="send-files"
    >
      <Field label={t("files")} htmlFor="send-files">
        <FilesToSend id="send-files" files={files} label={t("files")} disabled={pending} />
      </Field>
      <Field label={t("project")} htmlFor="send-files-project">
        <NativeSelect
          id="send-files-project"
          name="projectId"
          required
          defaultValue={start}
          onChange={(e) => setProjectId(e.target.value)}
          disabled={off}
        >
          {start === "" ? (
            <option value="" disabled>
              {"—"}
            </option>
          ) : null}
          <option value={NO_PROJECT}>{t("noProject")}</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" aria-disabled={off || none || undefined}>
          {off ? t("submitting") : t("submit")}
        </Button>
      </div>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

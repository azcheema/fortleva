"use client";

import { useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { ActionForm } from "@/components/action-form";
import { FilesToSend, sendsFiles, useFilesToSend, useRefusedFiles, type FilesHeld } from "@/components/files-to-send";
import { useDrawnAgain, useKeptText, type KeptText } from "@/components/kept-text";
import { Field, FormMessage } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useFormAction, useReach } from "@/components/use-reach";
// THE LEAF, NEVER THE BARREL. `@/modules/work` re-exports the brokered
// writer, whose graph reaches `withTenant` → the Prisma client → `pg`
// → Node's `util/types`, and this is a browser module: the build fails
// outright. `request-limits.ts` imports nothing at all, and its header
// records the measurement.
import { REQUEST_BODY_MAX, REQUEST_TITLE_MAX } from "@/modules/work/request-limits";
import type { PortalProjectOption } from "@/projects/portal";

import { startUploadAction } from "../../actions";
import { submitRequestAction } from "./actions";

type RequestWords = { projectId: string; title: string; body: string };

const isBlank = ({ title, body }: RequestWords): boolean => `${title}${body}`.trim() === "";

/**
 * THE REQUEST FORM — three fields and the files that belong to it (slice 153,
 * C119 (b)), and a refusal (a rate limit, a title that is too long, anything the
 * plane collapses into one message) leaves all of it as the client left it
 * (`<ActionForm>`). The files go up when Send is pressed, and the request is filed
 * once they are all there: with them, or not at all. The project picker is
 * the one that matters most: fallen back to its first project, it would
 * file the next press against the wrong one. The send-login form's spec
 * proves that in a browser; the fixture's client has one portal project, so
 * the request spec cannot see this picker move.
 *
 * A REQUEST LEFT HALF-WRITTEN IS THERE WHEN THE CLIENT COMES BACK
 * (`useKeptText`), with a line that says so and a way to throw it away — kept
 * until the redirect says it went through, so a refusal that arrives after
 * they have left the page loses nothing either. Its files wait with it and are
 * thrown away with it; and files alone keep the project they were picked for.
 *
 * NO TOAST, AND NO SUCCESS BRANCH AT ALL. The confirmation is
 * the thing itself: the action REDIRECTS to `/portal` on success (see
 * `actions.ts` for why that is a server redirect and not a
 * `router.push` after a `refresh`), where the new request is the top row
 * of the "Requested" group. So this component only ever renders a
 * pending state or a failure, which is why nothing here resets the
 * fields: on success it is gone.
 *
 * THE PROJECT PICKER IS A NATIVE `<select>`, not the Radix one. It needs
 * no client JS to be usable, it is keyboard-native, and the portal is
 * the surface where the fewest assumptions about the reader's browser
 * should be made. With exactly one project it is still rendered rather
 * than hidden: a client filing a request should be able to see which
 * project they are filing it against.
 */
export function RequestForm({ projects }: { projects: readonly PortalProjectOption[] }) {
  const reach = useReach();
  const kept = useKeptText<RequestWords>("request/new");
  const files = useFilesToSend("request/new", (file) => reach(() => startUploadAction(file)));
  useDrawnAgain(kept, (putBack) => {
    if (!putBack) files.empty();
  });
  return (
    <div className="flex flex-col gap-4">
      {kept.words !== null && isBlank(kept.words) ? null : kept.notice}
      <RequestFields key={kept.turn} projects={projects} kept={kept} files={files} />
    </div>
  );
}

function RequestFields({
  projects,
  kept,
  files,
}: {
  projects: readonly PortalProjectOption[];
  kept: Pick<KeptText<RequestWords>, "words" | "keep" | "drop">;
  files: FilesHeld;
}) {
  const t = useTranslations("portal.requests");
  /** Sent: what still stands in the fields is not kept again on the way out. */
  const went = useRef(false);
  const [state, action, pending] = useFormAction(submitRequestAction, () => {
    went.current = true;
    kept.drop();
    files.clear();
  });
  useRefusedFiles(files, state);
  const off = pending || files.busy;
  const [start] = useState(() => kept.words);
  // The project they had picked may no longer be shared with them. The list
  // would open on another one and the request go there: they choose again.
  const gone = start !== null && !projects.some((project) => project.id === start.projectId);
  const form = useRef<HTMLFormElement>(null);
  const holdsFiles = files.list.length > 0;

  const keep = () => {
    if (!form.current || went.current) return;
    const typed = new FormData(form.current);
    const said = (name: string) => String(typed.get(name) ?? "");
    const words = { projectId: said("projectId"), title: said("title"), body: said("body") };
    if (isBlank(words) && !holdsFiles) kept.drop();
    else kept.keep(words);
  };
  const keepNow = useEffectEvent(keep);
  useEffect(() => keepNow(), [holdsFiles]);

  return (
    <ActionForm
      ref={form}
      action={action}
      answer={state}
      saved="keep"
      before={sendsFiles(files)}
      onSubmit={(e) => {
        if (off) e.preventDefault();
      }}
      className="flex flex-col gap-4"
      onChange={keep}
    >
      <Field label={t("project")} htmlFor="request-project">
        <NativeSelect
          id="request-project"
          name="projectId"
          required
          defaultValue={gone ? "" : start?.projectId}
          disabled={off}
        >
          {gone ? (
            <option value="" disabled>
              {"—"}
            </option>
          ) : null}
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label={t("titleLabel")} htmlFor="request-title" hint={t("titleHint")}>
        <Input
          id="request-title"
          name="title"
          required
          maxLength={REQUEST_TITLE_MAX}
          defaultValue={start?.title}
          placeholder={t("titlePlaceholder")}
          disabled={off}
        />
      </Field>
      <Field label={t("body")} htmlFor="request-body" hint={t("bodyHint")}>
        <Textarea
          id="request-body"
          name="body"
          rows={5}
          maxLength={REQUEST_BODY_MAX}
          defaultValue={start?.body}
          placeholder={t("bodyPlaceholder")}
          disabled={off}
        />
      </Field>
      <Field label={t("files")} htmlFor="request-files" hint={t("filesHint")}>
        <FilesToSend id="request-files" files={files} label={t("files")} disabled={pending} />
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" aria-disabled={off || undefined}>
          {off ? t("submitting") : t("submit")}
        </Button>
      </div>
      {state && !state.ok ? <FormMessage state={state} /> : null}
    </ActionForm>
  );
}

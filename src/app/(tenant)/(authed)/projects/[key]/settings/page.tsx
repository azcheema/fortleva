import { Columns3Icon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { SectionCard, VisibilityBadge } from "@/components/semantic";
import { Button } from "@/components/ui/button";

import { loadProject } from "../data";
import { hasProjectSettings } from "../project-settings";
import { SaveTemplateButton } from "../save-template";
import {
  ProjectDangerZone,
  ProjectMoney,
  ProjectNames,
  ProjectNotes,
  ProjectScope,
  ProjectUpdateRhythm,
} from "./settings-forms";

export async function generateMetadata({ params }: { params: Promise<{ key: string }> }): Promise<Metadata> {
  const { key } = await params;
  const [project, t] = await Promise.all([loadProject(key), getTranslations("projects.settingsPage")]);
  return { title: `${project.key} · ${t("title")}` };
}

/**
 * /projects/[key]/settings (slice 156; founder decision C120 (b)): what a project is
 * set up with, once, in the order somebody starting one would think of it. Not a tab:
 * the gear in the project's header opens it, with the Overview tab lit.
 *
 * Each card saves itself and has its own gate in its own service; a reader who may
 * change none of them has no gear, and nothing stands at the address for them either.
 */
export default async function ProjectSettingsPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const project = await loadProject(key);
  if (!hasProjectSettings(project.caps)) notFound();
  const t = await getTranslations("projects.settingsPage");
  const tOverview = await getTranslations("projects.overview");
  const tTemplate = await getTranslations("projects.template");
  const tStages = await getTranslations("projects.stages");
  const base = `/projects/${project.key}`;

  return (
    <div className="flex max-w-(--content-form) flex-col gap-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t("title")}</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {t.rich("description", {
            overview: (chunks) => (
              <Link href={base} className="underline underline-offset-4 hover:text-foreground">
                {chunks}
              </Link>
            ),
          })}
        </p>
      </div>
      <SectionCard title={t("names")}>
        <ProjectNames project={project} />
      </SectionCard>
      <SectionCard id="scope" title={tOverview("scopeSummary")} description={t("scopeHint")}>
        <ProjectScope project={project} />
      </SectionCard>
      <SectionCard
        id="notes"
        title={tOverview("internal")}
        description={tOverview("internalHint")}
        actions={<VisibilityBadge value="INTERNAL" />}
      >
        <ProjectNotes project={project} />
      </SectionCard>
      <SectionCard id="updates" title={tOverview("updateCadence")} description={t("updatesHint")}>
        <ProjectUpdateRhythm project={project} />
      </SectionCard>
      <SectionCard id="money" title={t("money")} description={t("moneyHint")}>
        <ProjectMoney project={project} />
      </SectionCard>
      {project.caps.manageStages ? (
        <SectionCard title={tStages("title")} description={t("stagesHint")}>
          <Button asChild variant="outline" size="sm">
            <Link href={`${base}/stages`}>
              <Columns3Icon />
              {t("stages")}
            </Link>
          </Button>
        </SectionCard>
      ) : null}
      {/* Slice 124 (C100 (b)): start new projects from this one. */}
      {project.caps.saveTemplate ? (
        <SectionCard title={tTemplate("title")} description={tTemplate("description")}>
          <SaveTemplateButton projectId={project.id} projectKey={project.key} projectName={project.name} />
        </SectionCard>
      ) : null}
      <ProjectDangerZone project={project} />
    </div>
  );
}

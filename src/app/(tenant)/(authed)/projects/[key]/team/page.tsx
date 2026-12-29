import { redirect } from "next/navigation";

import { loadProject } from "../data";

/**
 * The team stands on the project's Overview since slice 156 (founder decision C120
 * (b)), where its other people and facts are. This was its tab until then, so the
 * address leads on: a saved link, or one in an old message, still arrives.
 */
export default async function ProjectTeamPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const project = await loadProject(key);
  redirect(`/projects/${project.key}#team`);
}

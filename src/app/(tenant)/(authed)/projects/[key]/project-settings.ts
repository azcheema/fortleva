import type { ProjectDetail } from "@/projects/service";

/**
 * Whether a project's Settings page (slice 156) holds anything for this reader. Each
 * part of it has a code of its own: what the project is called and how it is worked,
 * the rounding on invoices, the stages, the template, the archive. With none of them
 * there is no gear in the header, and the page is not there for a typed address.
 */
export const hasProjectSettings = (
  caps: Pick<ProjectDetail["caps"], "edit" | "delete" | "manageRounding" | "manageStages" | "saveTemplate">,
): boolean => caps.edit || caps.delete || caps.manageRounding || caps.manageStages || caps.saveTemplate;

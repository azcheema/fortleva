import {
  ArrowDownIcon,
  Building2Icon,
  CalendarClockIcon,
  FileSignatureIcon,
  FlagIcon,
  FolderIcon,
  FolderKanbanIcon,
  GlobeIcon,
  ListTodoIcon,
  MegaphoneIcon,
  ReceiptIcon,
  ReceiptTextIcon,
  TimerIcon,
  UsersIcon,
  VaultIcon,
  type LucideIcon,
} from "lucide-react";
import { getTranslations } from "next-intl/server";

import { VisibilityBadge, visibilityRowCue } from "@/components/semantic";
import { cn } from "@/lib/utils";

import { PICTURE, type PictureThing } from "./guide";

/** The sign each thing wears elsewhere: in the menu, on an empty page, in the project's facts. */
const ICONS: Record<string, LucideIcon> = {
  milestones: FlagIcon,
  tasks: ListTodoIcon,
  time: TimerIcon,
  updates: MegaphoneIcon,
  files: FolderIcon,
  contracts: FileSignatureIcon,
  agreements: ReceiptIcon,
  invoices: ReceiptTextIcon,
  contacts: UsersIcon,
  logins: VaultIcon,
  // The menu's Renewals: what is written about them here is that they renew.
  assets: CalendarClockIcon,
};

/**
 * HOW IT HANGS TOGETHER, drawn (slice 157): a client's box holds their projects,
 * what is agreed and charged, and what is kept for them; what is shared goes
 * down to the client's own page. Boxes and words, in the order they are met:
 * read aloud it is the same story, and nothing in it is a link, because the
 * menu beside it is where one goes.
 *
 * A thing the reader has nowhere in their menu is not in their picture either
 * (`held`), nor is the portal while the workspace has it off.
 */
export async function GuidePicture({ held, portal }: { held: ReadonlySet<string>; portal: boolean }) {
  const t = await getTranslations("guide.picture");
  const tAll = await getTranslations();
  const boxOf = (box: PictureThing["box"], title: string, line?: string, icon?: LucideIcon) => {
    const things = PICTURE.filter((thing) => thing.box === box && held.has(thing.needs));
    if (things.length === 0) return null;
    return (
      <div data-box={box} className="rounded-card border border-border bg-card p-3">
        <Name icon={icon} title={title} line={line} />
        <ul className="mt-3 flex flex-col gap-2.5">
          {things.map((thing) => {
            const Icon = ICONS[thing.id]!;
            return (
              <li key={thing.id} data-thing={thing.id} className="flex items-start gap-2.5">
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block text-sm">{tAll(thing.name as Parameters<typeof tAll>[0])}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t(`things.${thing.id}` as Parameters<typeof t>[0])}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const project = boxOf("project", t("project"), t("projectHint"), FolderKanbanIcon);
  const money = boxOf("money", t("money"));
  const kept = boxOf("kept", t("kept"));

  return (
    <div data-slot="guide-picture" className="@container flex flex-col gap-3">
      <div className="rounded-card border border-border bg-muted p-3">
        <Name icon={Building2Icon} title={t("client")} line={t("clientHint")} />
        {project || money || kept ? (
          <div className={cn("mt-3 grid items-start gap-3", project && (money || kept) && "@lg:grid-cols-2")}>
            {project}
            {money || kept ? (
              <div className="flex flex-col gap-3">
                {money}
                {kept}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {portal ? (
        <>
          <div className="flex items-start gap-2.5 px-3">
            <ArrowDownIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-col items-start gap-1">
              <VisibilityBadge value="CLIENT_VISIBLE" />
              <p className="text-xs text-muted-foreground">{t("shared")}</p>
            </div>
          </div>
          <div data-box="portal" className={cn("rounded-card border border-border bg-muted p-3", visibilityRowCue("CLIENT_VISIBLE"))}>
            <Name icon={GlobeIcon} title={t("portal")} line={t("portalHint")} />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** What a box is, over what is in it. */
function Name({ icon: Icon, title, line }: { icon?: LucideIcon; title: string; line?: string }) {
  return (
    <div className="flex items-start gap-2.5">
      {Icon ? <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : null}
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{title}</h3>
        {line ? <p className="text-xs text-muted-foreground">{line}</p> : null}
      </div>
    </div>
  );
}

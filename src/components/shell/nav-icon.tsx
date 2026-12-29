import {
  ActivityIcon,
  ArchiveIcon,
  BookOpenIcon,
  Building2Icon,
  CoinsIcon,
  FileSignatureIcon,
  FolderIcon,
  FolderKanbanIcon,
  HouseIcon,
  BellIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  Columns3Icon,
  InboxIcon,
  SearchIcon,
  KeyRoundIcon,
  ListTodoIcon,
  LayoutTemplateIcon,
  MegaphoneIcon,
  PaletteIcon,
  ReceiptTextIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  TagsIcon,
  TimerIcon,
  UserRoundIcon,
  UsersIcon,
  VaultIcon,
  type LucideProps,
} from "lucide-react";

import type { NavIcon as NavIconName } from "@/app/(tenant)/(authed)/nav";

/** One icon per concept, reused everywhere (UI.md §10). */
const ICONS: Record<NavIconName, React.ComponentType<LucideProps>> = {
  home: HouseIcon,
  inbox: InboxIcon,
  search: SearchIcon,
  clients: Building2Icon,
  projects: FolderKanbanIcon,
  // Every task in one list (slice 130). Not the checklist's ListChecks (a board
  // card's badge).
  tasks: ListTodoIcon,
  // The calendar of tasks (slice 128). Not Renewals' clock-calendar, and not
  // the due date's plain calendar (the history's and the calendar's "Move…").
  calendar: CalendarDaysIcon,
  // What happened across projects (slice 133).
  activity: ActivityIcon,
  time: TimerIcon,
  files: FolderIcon,
  // Not the key: that glyph is Roles' (and a login row's), and one icon
  // means one concept (UI.md §10).
  vault: VaultIcon,
  renewals: CalendarClockIcon,
  invoices: ReceiptTextIcon,
  contracts: FileSignatureIcon,
  reports: ChartColumnIcon,
  members: UsersIcon,
  guide: BookOpenIcon,
  settings: SettingsIcon,
  roles: KeyRoundIcon,
  preferences: SlidersHorizontalIcon,
  rates: CoinsIcon,
  // Same glyph as the rail's Time entry: one icon per concept.
  timeSettings: TimerIcon,
  // The vault's switches wear the vault's glyph, as Time's settings wear Time's.
  vaultSettings: VaultIcon,
  // The project's Updates tab wears the megaphone; its layouts do too.
  updateSettings: MegaphoneIcon,
  // Invoicing settings wear the invoices' glyph, as Time's settings wear Time's.
  invoiceSettings: ReceiptTextIcon,
  contractSettings: FileSignatureIcon,
  // The board's columns ARE its stages; a label is a tag.
  stageSettings: Columns3Icon,
  labelSettings: TagsIcon,
  // A project laid out in advance.
  templateSettings: LayoutTemplateIcon,
  // A bell is "reach me", the inbox tray is "what reached me": two
  // concepts, two glyphs.
  notifications: BellIcon,
  export: ArchiveIcon,
  design: PaletteIcon,
  account: UserRoundIcon,
};

export function NavIcon({ name, ...props }: { name: NavIconName } & LucideProps) {
  const Icon = ICONS[name];
  return <Icon aria-hidden="true" {...props} />;
}

import {
  Building2Icon,
  FileSignatureIcon,
  FileTextIcon,
  FolderKanbanIcon,
  GlobeIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  ReceiptIcon,
  ReceiptTextIcon,
  SquareCheckIcon,
  UserRoundIcon,
  type LucideProps,
} from "lucide-react";

import type { SearchEntityType } from "@/search/shape";

/** One glyph per kind of thing that can be found, the same on `/search` and in the ⌘K list (UI.md §10). */
export const KIND_ICON: Readonly<Record<SearchEntityType, React.ComponentType<LucideProps>>> = {
  CLIENT: Building2Icon,
  PROJECT: FolderKanbanIcon,
  CONTACT: UserRoundIcon,
  WORK_ITEM: SquareCheckIcon,
  DOCUMENT: FileTextIcon,
  INVOICE: ReceiptTextIcon,
  CONTRACT: FileSignatureIcon,
  AGREEMENT: ReceiptIcon,
  ASSET: GlobeIcon,
  CREDENTIAL_ITEM: KeyRoundIcon,
  COMMENT: MessageSquareIcon,
};

/** Kind → its word under `search.types`. An explicit map, so adding a kind without
 * its word is a type error rather than a raw key on screen (`notify/kind-copy.ts`). */
export const KIND_WORD = {
  CLIENT: "client",
  PROJECT: "project",
  CONTACT: "contact",
  WORK_ITEM: "workItem",
  DOCUMENT: "document",
  INVOICE: "invoice",
  CONTRACT: "contract",
  AGREEMENT: "agreement",
  ASSET: "asset",
  CREDENTIAL_ITEM: "credential",
  COMMENT: "comment",
} as const satisfies Readonly<Record<SearchEntityType, string>>;

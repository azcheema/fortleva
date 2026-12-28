"use client";

import { SendIcon, Trash2Icon, Undo2Icon, UploadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { RowActions, type RowAction } from "@/components/semantic";
import { afterClosingLayers } from "@/lib/after-closing-layers";

import { deleteDocumentAction, requestDocumentSignoffAction, withdrawDocumentSignoffAction } from "./actions";
import { NewVersionDialog, type FileOnPage } from "./new-version";

/** What the member may do with this one file: decided by the table, asked again by the service. */
export type FileOffers = {
  /** Put a new version on it. */
  readonly version: boolean;
  /** …and ask the client to approve that one in the same go. */
  readonly versionAsk: boolean;
  readonly signoff: boolean;
  readonly withdraw: boolean;
  readonly delete: boolean;
};

/**
 * ONE FILE'S DOWNLOAD AND ITS MENU. In the browser, unlike the table around it: a new
 * version is uploaded in a dialog that opens from the menu, and an item's icon is a
 * function, which no server component can hand over.
 *
 * `download` is the everyday verb, drawn by the table. A member who may do nothing
 * else gets it alone: a menu that can never act is noise in every row.
 */
export function FileRowActions({
  file,
  offers,
  returnTo,
  download,
}: {
  file: FileOnPage;
  offers: FileOffers;
  returnTo: string;
  download: React.ReactNode;
}) {
  const t = useTranslations("files");
  const tCommon = useTranslations("common");
  const [versioning, setVersioning] = useState(false);
  const hidden = [
    { name: "documentId", value: file.id },
    { name: "returnTo", value: returnTo },
  ];
  const items: RowAction[] = [
    ...(offers.version
      ? [
          {
            key: "version",
            label: t("newVersion.open"),
            icon: UploadIcon,
            onSelect: () => afterClosingLayers(() => setVersioning(true)),
          } satisfies RowAction,
        ]
      : []),
    ...(offers.signoff
      ? [
          {
            key: "signoff",
            label: t("requestSignoff"),
            icon: SendIcon,
            formAction: requestDocumentSignoffAction,
            // What the member had read: the service holds the question to it.
            hidden: [
              ...hidden,
              { name: "version", value: String(file.latestVersion) },
              { name: "answeredAt", value: file.approvalDecidedAt?.toISOString() ?? "" },
            ],
          } satisfies RowAction,
        ]
      : []),
    ...(offers.withdraw
      ? [
          {
            key: "withdraw",
            label: t("withdrawSignoff"),
            icon: Undo2Icon,
            formAction: withdrawDocumentSignoffAction,
            hidden,
          } satisfies RowAction,
        ]
      : []),
    ...(offers.delete
      ? [
          {
            key: "delete",
            label: t("delete"),
            icon: Trash2Icon,
            tone: "danger",
            confirm: t("deleteConfirm", { name: file.name }),
            formAction: deleteDocumentAction,
            hidden,
          } satisfies RowAction,
        ]
      : []),
  ];

  if (items.length === 0) {
    return (
      <div data-slot="row-actions" className="flex items-center justify-end gap-1">
        {download}
      </div>
    );
  }

  return (
    <>
      <RowActions label={tCommon("actionsFor", { name: file.name })} primary={download} items={items} />
      {versioning ? (
        <NewVersionDialog
          file={file}
          mayAsk={offers.versionAsk}
          returnTo={returnTo}
          onClose={() => setVersioning(false)}
        />
      ) : null}
    </>
  );
}

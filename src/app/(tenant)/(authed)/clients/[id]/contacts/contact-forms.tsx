"use client";

import { LanguagesIcon, MailIcon, PauseIcon, PlayIcon, Trash2Icon, UserMinusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ActionForm } from "@/components/action-form";
import { AutoForm } from "@/components/auto-form";
import { Field, FormMessage, InlineEdit, RowActions, StatusBadge, UndeliverableNote } from "@/components/semantic";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useFormAction } from "@/components/use-reach";
import { useRun } from "@/components/use-run";
// THE LEAF, NEVER THE SERVICE. `@/clients/contact-access` reaches
// `withTenant` → Prisma → `pg`, and this is a browser module.
import { hasPortalAccess, isInvitableStatus } from "@/clients/portal-status";
import type { ContactRow } from "@/clients/service";
import type { RowAction } from "@/components/semantic";
import { cn } from "@/lib/utils";

import {
  createContactAction,
  deleteContactAction,
  inviteContactAction,
  setContactLanguageAction,
  setContactPortalAccessAction,
  updateContactAction,
} from "../actions";

import { AddressTrigger, ChangeAddressDialog } from "./change-address";
import { CONTACT_GRID } from "./grid";

const PROFILES = ["CONTACT_PRIMARY", "CONTACT_COLLABORATOR"] as const;
const LANGUAGES = ["sv", "en"] as const;

/**
 * The "Last visit …" line under the address, a whole sentence
 * formatted on the server in the member's locale and zone, its date
 * unbreakable (a phone's narrow address track wraps it as "Last signed
 * in / Sep 29, 2026", never mid-date). `text: null` for a contact who
 * was never given access — the status chip already says so, and the
 * line keeps its height, so on a desktop every row stays one height.
 */
export type SignInLine = {
  readonly text: string | null;
  /** Asked in, and no invitation of theirs works: somebody has to send another. */
  readonly lockedOut?: boolean;
};

/**
 * What the reader may do to a contact row, derived by the page from two
 * answers for ONE code, `client:manage_contacts` (OPEN_QUESTIONS C48):
 * the RECORD needs the permission alone — gate 4, what
 * `authorizeContactRecordWrite` checks — and the PORTAL verbs need it on
 * all four gates, so they go when the portal is closed and the record
 * does not. None ever offers more than the service behind it allows
 * (§3.1's "hidden, never disabled"); `edit` is stricter, keeping an
 * archived client's records read-only as the tab always has.
 */
export type ContactRowAbilities = {
  /** Change the record's fields: the permission AND a live client. */
  readonly edit: boolean;
  /** Erase the record: the permission, whatever the client's status. */
  readonly erase: boolean;
  /** Invite / Resend: the portal verbs AND a live client (`inviteContact` refuses an archived one). */
  readonly invite: boolean;
  /** Pause / Resume / End access: the portal verbs, whatever the client's status. */
  readonly takeAccess: boolean;
};

/**
 * One contact row. A list of people is CONTENT (founder mandate 1): the
 * five permanently-mounted inputs are gone, every value renders as
 * text, and a click, Enter, Space or F2 turns one into the control it
 * already looked like, which saves itself.
 *
 * The remove verb moved into the row's `⋯` menu: a solid red button on
 * every row of every table was the highest-chroma object on the page.
 * Since the invite flow's surfaces it shares that menu with the portal
 * verbs — Invite, Resend, Pause, Resume, End access — which are offered
 * strictly by `portalStatus`; the table below `items` is the map.
 */
export function ContactRowForm({
  clientId,
  contact,
  signIn,
  undeliverable,
  askedToSign,
  can,
}: {
  clientId: string;
  contact: ContactRow;
  /** `null` when the reader may not see sign-ins (C46): no line at all. */
  signIn: SignInLine | null;
  /**
   * Fortleva has stopped mailing this address (slice 103, C71 (d)): it
   * bounced for good, or its owner reported our mail as spam — the line
   * never says which. Fixing the address clears it.
   */
  undeliverable: boolean;
  /** A contract out for signature waits for them, and names the address they have now. */
  askedToSign: boolean;
  can: ContactRowAbilities;
}) {
  const t = useTranslations("clients.contacts");
  const tCommon = useTranslations("common");
  // THE SHARED HOOK, not a fifth copy of it. `useRun` exists because an
  // action failure must never look like a revert (AGENTS.md), and it had
  // already been extracted once for that reason; a review of this file's
  // hand-rolled twin is what moved it to `src/components`.
  const { run } = useRun();
  const [changingAddress, setChangingAddress] = useState(false);

  const profiles = PROFILES.map((p) => ({ value: p, label: t(`profiles.${p}`) }));
  const profileLabel = t(`profiles.${contact.portalProfile}`);
  // It yields beside the row's menu: on a phone the two share half a card, and the longest
  // word in Swedish pushed the menu 4px past its edge (slice 154).
  const status = (
    <StatusBadge domain="portalStatus" value={contact.portalStatus} className="min-w-0 shrink" labelClassName="truncate" />
  );

  /**
   * THE VERBS ARE A FUNCTION OF `portalStatus`, and the mapping is the
   * service's own allowlist read backwards — §3.1's "hidden, never
   * disabled" applied so that no control is drawn which
   * `contact-access.ts` would then refuse:
   *
   * | status | offered | needs (`can.…`) |
   * |---|---|---|
   * | NO_ACCESS | Invite | `invite` — the portal and a live client |
   * | NO_ACCESS | Delete record | `erase` — the permission |
   * | INVITED | Resend | `invite` |
   * | INVITED | End access | `takeAccess` — the portal |
   * | ACTIVE | Pause · End access | `takeAccess` |
   * | SUSPENDED | Resume · End access | `takeAccess` |
   * | REVOKED | Invite | `invite` |
   * | REVOKED | Delete record | `erase` |
   * | any | Write in Swedish / English | `edit` — the permission and a live client |
   *
   * The right-hand column is the fix for an archived client losing the
   * only control that ends portal access — see `page.tsx` for why the
   * page computes the gates it does.
   *
   * **A REVOKED ROW OFFERS INVITE AGAIN** (founder decision, 2026-09-23
   * — OPEN_QUESTIONS C28), which is why its two rows above are identical
   * to NO_ACCESS's. It used to offer nothing but Delete, and that made
   * ending somebody's access an absorbing state: a client contact who
   * came back a year later could not be given access and could not be
   * erased either, because `deleteContact` refuses anybody who has
   * written in the portal. The verb simply was not there and nothing
   * said why.
   *
   * It mints a FRESH invitation rather than resending one — hence the
   * label, and hence `resend` staying bound to INVITED alone. Their
   * released assignments do not come back with it.
   *
   * **INVITE AND RESEND ARE ONE CALL.** The label differs because the
   * member's act differs; the server sees `inviteContact` either way
   * (told where the person stood on this page, so that it is refused once a
   * colleague has ended their access), and it supersedes any live token so a
   * forwarded link dies the moment a new one is sent. A second code path would
   * either mint two live invitations or trip the partial unique.
   *
   * **DELETE IS NOT REVOKE**, and the two now sit one above the other:
   * `deleteContact` erases the record and admits only NO_ACCESS or
   * REVOKED, so on anyone who can still sign in the only offered
   * destructive verb is the one that cuts them off.
   *
   * The questions are SHORT because UI.md §5.9 gives a destructive verb
   * one line in the row and no modal. How many tasks actually came back
   * is in the success toast — which is also the only place the number
   * can be honest, since `setContactPortalAccess` counts them as it
   * releases them.
   */
  const items: RowAction[] = [];
  // INVITING NEEDS THE PORTAL AND A LIVE CLIENT (`can.invite`) —
  // `inviteContact` refuses an archived one, so offering it there would
  // be a control that only ever produces a refusal.
  if (can.invite && isInvitableStatus(contact.portalStatus)) {
    // `resend` is INVITED alone: a REVOKED row gets a FRESH invitation,
    // so it reads "Invite", not "Send the invitation again".
    const resend = contact.portalStatus === "INVITED";
    items.push({
      key: resend ? "resend" : "invite",
      label: resend ? t("resend") : t("invite"),
      icon: MailIcon,
      onSelect: () => run(() => inviteContactAction(clientId, contact.id, contact.portalStatus)),
    });
  }
  // THE LANGUAGE IS ONE CLICK, NOT A SEVENTH FIELD OF THE ROW (slice 151): said
  // once about a person, mostly when they are added. The one they do not have is
  // offered; both for somebody added before anybody was asked.
  if (can.edit) {
    for (const language of LANGUAGES) {
      if (language === contact.locale) continue;
      items.push({
        key: `language-${language}`,
        label: t(`language.write.${language}`),
        icon: LanguagesIcon,
        onSelect: () => run(() => setContactLanguageAction(clientId, contact.id, language)),
      });
    }
  }
  // EVERYTHING BELOW IGNORES THE CLIENT'S STATUS, because every one of
  // them TAKES ACCESS AWAY or erases a record, and an archived client must
  // not be a client whose people cannot be cut off. The three access
  // verbs are portal verbs (`can.takeAccess`); erasing the record is not
  // (`can.erase`, C48).
  if (can.takeAccess) {
    if (contact.portalStatus === "ACTIVE") {
      // NO `confirm`, and its absence is deliberate rather than an
      // omission. `rowActionNeedsConfirm` asks only for a `tone:
      // "danger"` item, so a `confirm` on this one was a string nothing
      // read — the menu click acted immediately and the question never
      // appeared. The verb does not earn the danger weight either: it is
      // the founder's "they will be back", it keeps their tasks, and
      // Resume is one click in the same menu. So it acts on one click,
      // like Resume, and the audit row is what records that it happened.
      items.push({
        key: "pause",
        label: t("pauseAccess"),
        icon: PauseIcon,
        onSelect: () => run(() => setContactPortalAccessAction(clientId, contact.id, "PAUSE")),
      });
    }
    if (contact.portalStatus === "SUSPENDED") {
      items.push({
        key: "resume",
        label: t("resumeAccess"),
        icon: PlayIcon,
        onSelect: () => run(() => setContactPortalAccessAction(clientId, contact.id, "RESUME")),
      });
    }
    if (hasPortalAccess(contact.portalStatus)) {
      items.push({
        key: "revoke",
        label: t("revokeAccess"),
        icon: UserMinusIcon,
        tone: "danger",
        confirm: t("revokeConfirm"),
        onSelect: () => run(() => setContactPortalAccessAction(clientId, contact.id, "REMOVE")),
      });
    }
  }
  if (can.erase) {
    // NO_ACCESS **or REVOKED**, matching `deleteContact`'s own guard:
    // both mean "no live access". Until the invite slice, REVOKED was
    // unreachable; the moment `portalStatus` had a writer, gating on
    // NO_ACCESS alone made the erasure control invisible for exactly the
    // people an erasure request is about — a member ends access and the
    // Delete action disappears. Found by a fresh code review.
    //
    // It is offered even to a contact who has WRITTEN in the portal,
    // where `deleteContact` always refuses. Hiding it would need a
    // per-contact "has written anything" count on the hottest read of
    // this page, and the refusal says the answer a member needs either
    // way: the record is kept and cannot be deleted. **It deliberately
    // does NOT advise ending their access** — that guard sits below the
    // status check in `deleteContact`, so it is reachable only for a
    // NO_ACCESS or REVOKED contact, who has no access to end.
    if (contact.portalStatus === "NO_ACCESS" || contact.portalStatus === "REVOKED") {
      items.push({
        key: "remove",
        label: t("removeContact"),
        icon: Trash2Icon,
        tone: "danger",
        confirm: t("removeConfirm"),
        onSelect: () => run(() => deleteContactAction(clientId, contact.id)),
      });
    }
  }

  const trailing = (
    <span className="flex min-w-0 items-center justify-between gap-2 @max-[59rem]:order-2">
      {status}
      {items.length > 0 ? (
        <RowActions label={tCommon("actionsFor", { name: contact.name })} items={items} />
      ) : null}
    </span>
  );

  // With access, the address is their sign-in, and changing it is a step of its
  // own (`change-address.tsx`); the service refuses it as a field either way.
  const signsInWithIt = hasPortalAccess(contact.portalStatus);
  // Their access ended by a colleague while the dialog stood open: closed for
  // good, not until they are next invited.
  if (changingAddress && !signsInWithIt) setChangingAddress(false);
  const emailField = (readOnly: boolean) =>
    signsInWithIt && !readOnly ? (
      <AddressTrigger address={contact.email} onOpen={() => setChangingAddress(true)} />
    ) : (
      <InlineEdit
        kind="text"
        name="email"
        value={contact.email}
        label={t("email")}
        placeholder={tCommon("notSet")}
        readOnly={readOnly}
        density="table"
        inputProps={{ required: true, inputMode: "email", autoComplete: "email" }}
        className={readOnly ? readOnlyClass : undefined}
      />
    );

  // Two cells have a line under them, the address (their last visit) and the
  // portal profile (their language), so the row aligns to the TOP: every value
  // shares the first line and the lines hang under it. Both keep their height
  // when there is nothing to say, so every row is as tall as the next.
  // Top-aligned, a READ-ONLY value (an archived client, seen by a manager) is a
  // bare 20px line beside the 28px chip-and-actions cell, so it sat 4px high;
  // `min-h-7` gives it the editable resting box's height.
  const readOnlyClass = "min-h-7 px-2.5";

  // IN A CARD THAT IS NOT WIDE ENOUGH FOR SIX COLUMNS (`grid.ts`; a phone, and half a
  // window) the row is two or three columns and has no headings over it: the name with
  // the person's standing beside it, then the whole address (half a card cut it off),
  // then the rest, each under its own word. The order on the screen only; the order
  // it is read in stays the headings'.
  const ownWord = (words: string) => (
    <span aria-hidden="true" className="px-2.5 pt-1 text-2xs text-muted-foreground @min-[59rem]:hidden">
      {words}
    </span>
  );

  const values = (readOnly: boolean) => (
    <>
      <InlineEdit
        kind="text"
        name="name"
        value={contact.name}
        label={t("name")}
        placeholder={tCommon("notSet")}
        readOnly={readOnly}
        density="table"
        inputProps={{ required: true }}
        controlClassName="font-medium"
        display={<span className="font-medium">{contact.name}</span>}
        className={cn("@max-[59rem]:order-1 @min-[30rem]:@max-[59rem]:col-span-2", readOnly && readOnlyClass)}
      />
      {/*
        UNDER THE ADDRESS, NOT A SEVENTH COLUMN. The card is capped near
        1030px and the six tracks are sized to their longest values
        (`grid.ts`); a fixed track for the date truncated "PORTAL
        PROFILE", the phone number and the name at 1440px. The address
        is the widest track and the identity the person signs in with,
        and a whole sentence needs no header — so no label trick for a
        phone, where the headers are hidden, or for a screen reader,
        for which the header row is `aria-hidden`. The undelivered note
        (slice 103) is a fact about the ADDRESS, so it hangs there too.
      */}
      <div className="flex min-w-0 flex-col @max-[59rem]:order-3 @max-[59rem]:col-span-full">
        {emailField(readOnly)}
        {signIn !== null ? (
          <span
            data-slot="contact-sign-in"
            className={cn("min-h-4 px-2.5 text-xs", signIn.lockedOut ? "text-(--tone-caution-fg)" : "text-muted-foreground")}
          >
            {signIn.text}
          </span>
        ) : null}
        {undeliverable ? (
          <UndeliverableNote slot="contact-undeliverable" text={t("undeliverable")} className="px-2.5" />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col @max-[59rem]:order-4">
        {ownWord(t("jobTitle"))}
        <InlineEdit
          kind="text"
          name="title"
          value={contact.title ?? ""}
          label={t("jobTitle")}
          placeholder={tCommon("notSet")}
          readOnly={readOnly}
          density="table"
          className={readOnly ? readOnlyClass : undefined}
        />
      </div>
      <div className="flex min-w-0 flex-col @max-[59rem]:order-5">
        {ownWord(t("phone"))}
        <InlineEdit
          kind="text"
          name="phone"
          value={contact.phone ?? ""}
          label={t("phone")}
          placeholder={tCommon("notSet")}
          readOnly={readOnly}
          density="table"
          controlClassName="num"
          display={<span className="num">{contact.phone}</span>}
          className={readOnly ? readOnlyClass : undefined}
        />
      </div>
      <div className="flex min-w-0 flex-col @max-[59rem]:order-6 @max-[30rem]:col-span-full">
        {ownWord(t("profile"))}
        <InlineEdit
          kind="select"
          name="portalProfile"
          value={contact.portalProfile}
          label={t("profile")}
          placeholder={profileLabel}
          options={profiles}
          readOnly={readOnly}
          density="table"
          // A setting, not a fact about the person: it reads at hint
          // weight until someone goes looking for it.
          display={<span className="text-xs text-muted-foreground">{profileLabel}</span>}
          className={readOnly ? readOnlyClass : undefined}
        />
        <span data-slot="contact-language" className="min-h-4 px-2.5 text-xs text-muted-foreground">
          {contact.locale ? (
            <>
              <span className="sr-only">{t("language.label")}: </span>
              {t(`language.names.${contact.locale}`)}
            </>
          ) : null}
        </span>
      </div>
    </>
  );

  if (!can.edit) {
    return (
      <li className={`grid ${CONTACT_GRID} items-start py-1.5 pr-3 pl-1.5 text-sm`}>
        {values(true)}
        {trailing}
      </li>
    );
  }

  return (
    <li className="py-1.5 pr-3 pl-1.5">
      <AutoForm action={updateContactAction} className={`grid ${CONTACT_GRID} items-start`}>
        <input type="hidden" name="clientId" value={clientId} />
        <input type="hidden" name="contactId" value={contact.id} />
        {values(false)}
        {trailing}
      </AutoForm>
      {changingAddress && hasPortalAccess(contact.portalStatus) ? (
        <ChangeAddressDialog
          clientId={clientId}
          contact={contact}
          access={contact.portalStatus}
          portalOpen={can.invite}
          askedToSign={askedToSign}
          onClose={() => setChangingAddress(false)}
        />
      ) : null}
    </li>
  );
}

/** Inline add: name + email required; Enter adds the next (UI.md rule 2). */
export function CreateContactForm({
  clientId,
  canInvite,
  hasMain,
  language,
}: {
  clientId: string;
  /**
   * The portal verbs are open to this reader (`ContactRowAbilities.invite`).
   * Without them — the portal switched off (C48) — a contact can still be
   * added, and the tick is not offered: `inviteContact` would refuse it.
   */
  canInvite: boolean;
  /**
   * Whether the client has a main contact already. Without one nobody there can
   * approve or sign anything, so the first person is proposed as it.
   */
  hasMain: boolean;
  /** The workspace's own, chosen until the member says otherwise. */
  language: (typeof LANGUAGES)[number];
}) {
  const t = useTranslations("clients.contacts");
  const [state, action, pending] = useFormAction(createContactAction);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state?.ok) {
      // A caution (slice 103: added, but the invitation's mail did not go).
      if (state.caution) toast.warning(state.message);
      else toast.success(state.message);
      nameRef.current?.focus();
    }
  }, [state]);
  return (
    <ActionForm action={action} answer={state} saved="clear" className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
      <input type="hidden" name="clientId" value={clientId} />
      <Field label={t("name")} htmlFor="ct-name">
        <Input id="ct-name" ref={nameRef} name="name" required disabled={pending} />
      </Field>
      <Field label={t("email")} htmlFor="ct-email">
        <Input id="ct-email" name="email" type="email" required disabled={pending} />
      </Field>
      <Field label={t("jobTitle")} htmlFor="ct-title">
        <Input id="ct-title" name="title" disabled={pending} />
      </Field>
      <Field label={t("phone")} htmlFor="ct-phone">
        <Input id="ct-phone" name="phone" className="num" disabled={pending} />
      </Field>
      <Field label={t("profile")} htmlFor="ct-profile">
        <NativeSelect
          // Drawn again when the answer changes: a select keeps the choice it was drawn with.
          key={hasMain ? "another" : "first"}
          id="ct-profile"
          name="portalProfile"
          defaultValue={hasMain ? "CONTACT_COLLABORATOR" : "CONTACT_PRIMARY"}
          disabled={pending}
        >
          {PROFILES.map((p) => (
            <option key={p} value={p}>
              {t(`profiles.${p}`)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label={t("language.label")} htmlFor="ct-language">
        <NativeSelect id="ct-language" name="locale" defaultValue={language} disabled={pending}>
          {LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {t(`language.names.${l}`)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <p className="col-span-2 text-xs text-muted-foreground sm:col-span-3">{t("profilesHint")}</p>
      <div className="col-span-2 flex flex-wrap items-center justify-between gap-3 sm:col-span-3">
        {/*
          THE SHORTCUT FOR THE COMMON CASE (founder decision, 2026-09-23).
          The row keeps its own Invite verb — every contact that exists
          today was added before there was anything to tick — and this
          saves the second trip for the ones added from now on.

          A Radix `<Checkbox>` rather than `<NativeCheckbox>`: this is an
          `<ActionForm>`, not an `<AutoForm>`, so nothing here needs
          a bubbling `change` event, and Radix's hidden bubble input posts
          the value. Inside an AutoForm it would have auto-submitted the
          row on every toggle.

          It stands under the six fields, beside the button, because it is
          a DECISION about the person rather than a fact about them: in the
          grid beside "Phone" it would read as another field to fill in.
        */}
        {canInvite ? (
          <Label className="flex items-center gap-2.5 font-normal">
            <Checkbox name="invite" value="1" disabled={pending} />
            {t("inviteOnAdd")}
          </Label>
        ) : null}
        <Button type="submit" disabled={pending}>
          {pending ? t("adding") : t("add")}
        </Button>
      </div>
      {state && !state.ok ? <FormMessage state={state} className="col-span-2 sm:col-span-3" /> : null}
    </ActionForm>
  );
}

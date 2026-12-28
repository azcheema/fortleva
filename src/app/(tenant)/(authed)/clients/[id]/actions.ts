"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";

import { createProjectFromForm } from "@/app/(tenant)/(authed)/projects/create-from-form";
import { AuthzError, type DenialReason } from "@/authz/errors";
import { assignMemberToClient, unassignMemberFromClient } from "@/clients/assignments";
import {
  changeContactAddress,
  inviteContact,
  setContactPortalAccess,
  type PortalAccessAction,
} from "@/clients/contact-access";
import {
  archiveClient,
  createContact,
  deleteContact,
  unarchiveClient,
  updateClient,
  updateClientNotes,
  updateContact,
  type ClientCardPatch,
  type ClientCtx,
} from "@/clients/service";
import type { ContactPortalStatusName } from "@/clients/portal-status";
import { DomainError } from "@/lib/domain-error";
import { caution, field, has, runForm, strictDateField, type Caution, type FormResult } from "@/lib/server-actions";
import type { DeliveryOutcome } from "@/mailer";
import { requireTenantContext } from "@/members/tenant-context";
import { createService, deleteService, endService, setAgreementRunning, updateService, type ServicePatch } from "@/services/service";

/**
 * Server actions for /clients/[id]/*. Every one derives tenant + actor
 * from the session and lets the service authorize + scope + audit in
 * one transaction; here we only parse the form and pick the message.
 */

const uuid = z.uuid();
const VAT_PROFILES = ["SE_DOMESTIC", "EU_REVERSE_CHARGE", "OUTSIDE_SCOPE"] as const;

const ctxOf = async () => {
  const { membership, actor } = await requireTenantContext();
  return { tenantId: membership.tenantId, actor };
};

const path = (clientId: string, sub = "") => `/clients/${clientId}${sub}`;

const invalid = async (): Promise<FormResult> => ({
  ok: false,
  message: (await getTranslations("common"))("invalidInput"),
});

// ── Company card (AutoForm posts the field that was changed) ──

export async function updateClientCardAction(formData: FormData): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  if (!clientId.success) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const patch: ClientCardPatch = {};
  const text = (name: keyof ClientCardPatch & string) => {
    if (has(formData, name)) (patch as Record<string, string | null>)[name] = field(formData, name);
  };
  for (const f of [
    "name",
    "orgNr",
    "vatNumber",
    "countryCode",
    "addressLine1",
    "addressLine2",
    "postalCode",
    "city",
    "billingEmail",
    "invoiceLocale",
  ] as const) {
    text(f);
  }
  if (has(formData, "vatProfile")) {
    const v = field(formData, "vatProfile");
    patch.vatProfile = VAT_PROFILES.includes(v as (typeof VAT_PROFILES)[number])
      ? (v as (typeof VAT_PROFILES)[number])
      : null;
  }
  const r = await runForm(path(clientId.data), async () => {
    await updateClient(ctx, clientId.data, patch);
    return tCommon("saved");
  });
  if (r.ok) revalidatePath(path(clientId.data), "layout");
  return r;
}

export async function updateClientNotesAction(formData: FormData): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  if (!clientId.success) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const r = await runForm(path(clientId.data), async () => {
    await updateClientNotes(ctx, clientId.data, field(formData, "internalNotes"));
    return tCommon("saved");
  });
  if (r.ok) revalidatePath(path(clientId.data));
  return r;
}

export async function setClientArchivedAction(
  clientId: string,
  archived: boolean,
): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.overview");
  const r = await runForm(path(clientId), async () => {
    if (archived) {
      await archiveClient(ctx, clientId);
      return t("archivedToast");
    }
    await unarchiveClient(ctx, clientId);
    return t("restoredToast");
  });
  if (r.ok) {
    revalidatePath(path(clientId), "layout");
    revalidatePath("/clients");
  }
  return r;
}

// ── Assignments ─────────────────────────────────────────────────────

export async function assignClientMemberAction(
  clientId: string,
  memberId: string,
  memberName: string,
): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(memberId).success) return invalid();
  const { tenantId, actor } = await ctxOf();
  const t = await getTranslations("assignments");
  const r = await runForm(path(clientId), async () => {
    await assignMemberToClient({ tenantId, actor, memberId, clientId });
    return t("added", { name: memberName });
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

export async function unassignClientMemberAction(
  clientId: string,
  memberId: string,
  memberName: string,
): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(memberId).success) return invalid();
  const { tenantId, actor } = await ctxOf();
  const t = await getTranslations("assignments");
  const r = await runForm(path(clientId), async () => {
    await unassignMemberFromClient({ tenantId, actor, memberId, clientId });
    return t("removed", { name: memberName });
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

// ── Contacts (records) ──────────────────────────────────────────────

const profileOf = (v: string | null) =>
  v === "CONTACT_PRIMARY" ? "CONTACT_PRIMARY" : "CONTACT_COLLABORATOR";

export async function createContactAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  if (!clientId.success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const name = field(formData, "name") ?? "";
  // THE TICK IS THE SHORTCUT FOR THE COMMON CASE (founder decision,
  // 2026-09-23) — the row still carries its own Invite verb, because
  // every contact that exists today was added before there was anything
  // to tick. A checkbox posts nothing when it is clear, so PRESENCE is
  // the value, which is exactly what `has()` means and what this file
  // already uses seven times over.
  const invite = has(formData, "invite");
  const r = await runForm(path(clientId.data, "/contacts"), async () => {
    const created = await createContact(ctx, clientId.data, {
      name,
      email: field(formData, "email") ?? "",
      title: field(formData, "title"),
      phone: field(formData, "phone"),
      portalProfile: profileOf(field(formData, "portalProfile")),
      locale: field(formData, "locale"),
    });
    if (!invite) return t("added", { name: name.trim() });
    // **TWO CALLS, TWO TRANSACTIONS, TWO AUDIT ROWS** (`contact.created`
    // then `contact.invited`), rather than an `invite` flag threaded
    // through `createContact`. The two acts are genuinely separate — one
    // records a person, the other sends them a credential-bearing link —
    // and folding them together would put a mail send inside the
    // record-keeping path for every caller of it, including the ones
    // that must never send anything.
    // **A PORTAL THAT IS OFF IS NOT A FAILED ADD** (slice 79, C48). The
    // record needs only the permission and the invitation needs the
    // portal, so a tick posted after the portal was switched off — a page
    // loaded before the switch, or a crafted post — now commits the
    // contact and is refused only for the invite. Saying "could not add"
    // over a contact who was added would send the member to add them
    // again and trip the email unique. Any other refusal still fails.
    let mailed: DeliveryOutcome;
    try {
      ({ mailed } = await inviteContact(ctx, created.id, { seen: "NO_ACCESS" }));
    } catch (e) {
      if (e instanceof AuthzError && PORTAL_CLOSED.has(e.reason)) {
        return t("addedNotInvited", { name: name.trim() });
      }
      // Nor is one invitation too many (slice 144): they are on the list now.
      if (e instanceof DomainError && e.code === "INVITE_LIMITED") {
        return caution(t("addedInviteLimited", { name: name.trim() }));
      }
      throw e;
    }
    // Recorded, invited, and possibly not DELIVERED — `inviteContact`
    // reports a send failure rather than throwing it, because the
    // invitation itself has committed by then. Resend is the recovery and
    // it lives in the row's own menu — unless the address is one Fortleva no
    // longer mails (slice 103), when fixing the address is.
    // A caution, never a green tick, when the invitation's mail did not go.
    if (mailed === "suppressed") return caution(t("addedUndeliverable", { name: name.trim() }));
    return mailed === "sent"
      ? t("addedAndInvited", { name: name.trim() })
      : caution(t("addedNotSent", { name: name.trim() }));
  });
  // **REVALIDATED EVEN ON FAILURE, and the tick is why.** `createContact`
  // and `inviteContact` are two transactions, so the second can refuse
  // after the first has committed — a contact who exists on a page that
  // was never re-rendered. The member then reads "could not add" over a
  // list that does not show the person, and adds them again, which fails
  // on the email unique. A revalidation costs one render and makes the
  // screen agree with the database whatever happened. Raised by this
  // slice's review.
  revalidatePath(path(clientId.data), "layout");
  return r;
}

/** The refusals that mean "the portal module is closed", not "you may not" — `requireAccess`'s gates 1–3. */
const PORTAL_CLOSED: ReadonlySet<DenialReason> = new Set<DenialReason>([
  "FEATURE_DISABLED",
  "NOT_ENTITLED",
  "DISABLED_BY_TENANT",
]);

/**
 * THE INVITATION THAT FOLLOWS A CHANGE ALREADY SAVED (slice 144): a new address,
 * or a resume with no password left to resume. The change has committed, so
 * nothing that stops the invitation may read as if it had not — the portal
 * switched off, the client archived, a mail that did not go, a colleague who
 * ended the access in between. Each is a caution
 * on top of it, and the row shows where the person stands.
 */
async function thenInvite(ctx: ClientCtx, contactId: string, sent: string): Promise<string | Caution> {
  const t = await getTranslations("clients.contacts");
  try {
    const { mailed } = await inviteContact(ctx, contactId, { seen: "INVITED" });
    if (mailed === "suppressed") return caution(t("invitedUndeliverable"));
    return mailed === "sent" ? sent : caution(t("invitedNotSent"));
  } catch (e) {
    if (!(e instanceof AuthzError || e instanceof DomainError)) {
      // Its name only: a driver's message may quote the row.
      console.error(`[contact-invite] no invitation after a saved change: ${e instanceof Error ? e.name : typeof e}`);
    }
    return caution(t("savedNotInvited"));
  }
}

/**
 * Links to shared logins that died with the access are SAID, as they are when a
 * member leaves: a colleague sent them, and may have to send them again.
 */
async function alsoCancelled(
  said: string | Caution,
  links: number,
  which: "linksCancelled" | "linksCancelledOld",
): Promise<string | Caution> {
  if (links === 0) return said;
  const t = await getTranslations("clients.contacts");
  const message = `${typeof said === "string" ? said : said.message}. ${t(which)}`;
  return typeof said === "string" ? message : caution(message);
}

/** A new address for somebody with access: the old one's sign-in ends, and the new one is invited. */
export async function changeContactAddressAction(clientId: string, contactId: string, address: string): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(contactId).success || typeof address !== "string") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const tCommon = await getTranslations("common");
  const r = await runForm(path(clientId, "/contacts"), async () => {
    const { changed, status, cancelledLinks } = await changeContactAddress(ctx, contactId, address);
    if (!changed) return tCommon("saved");
    const said = status === "INVITED" ? await thenInvite(ctx, contactId, t("addressChangedInvited")) : t("addressChanged");
    return alsoCancelled(said, cancelledLinks, "linksCancelledOld");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

/**
 * INVITE, AND RESEND, AND THEY ARE THE SAME CALL. `inviteContact`'s
 * allowlist admits NO_ACCESS (a first invitation), REVOKED (they come back)
 * and INVITED (the legitimate resend) and supersedes any live token, so a second code
 * path for "resend" would either mint two live invitations or trip the
 * `contact_invite_one_live_idx` partial unique. The row picks the LABEL
 * from the status and says here which status that was (`seen`): it is refused
 * once the person stands elsewhere, a colleague having ended their access.
 */
export async function inviteContactAction(
  clientId: string,
  contactId: string,
  seen: ContactPortalStatusName,
): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(contactId).success || typeof seen !== "string") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const r = await runForm(path(clientId, "/contacts"), async () => {
    // `mailed` is "failed" when the transport refused AFTER the invitation
    // committed, and "suppressed" when Fortleva no longer mails the address
    // (slice 103). Saying "sent" then would be a lie the member could only
    // discover by asking the client whether anything arrived — so each is a
    // caution toast.
    const { mailed } = await inviteContact(ctx, contactId, { seen });
    if (mailed === "suppressed") return caution(t("invitedUndeliverable"));
    return mailed === "sent" ? t("invited") : caution(t("invitedNotSent"));
  });
  // "layout", not the tab: `portalStatus` is read by the client's Portal
  // tab and by View-as-Contact as well as by this list.
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

/**
 * PAUSE, RESUME, REMOVE — the founder's three verbs, one action.
 *
 * The success message is picked by the verb, and the REMOVE one carries
 * `releasedTasks`: how many tasks came back to the team. That number is
 * knowable only after the act — the service returns it — which is why it
 * is reported here rather than asked in the row's confirmation, where
 * UI.md §5.9 gives a destructive verb one short line and no modal.
 */
export async function setContactPortalAccessAction(
  clientId: string,
  contactId: string,
  action: PortalAccessAction,
): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(contactId).success) return invalid();
  if (action !== "PAUSE" && action !== "RESUME" && action !== "REMOVE") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const r = await runForm(path(clientId, "/contacts"), async () => {
    const result = await setContactPortalAccess(ctx, contactId, action);
    if (action === "PAUSE") return t("accessPaused");
    if (action === "RESUME") {
      return result.status === "INVITED" ? thenInvite(ctx, contactId, t("accessResumedInvited")) : t("accessResumed");
    }
    // A SEPARATE SENTENCE FOR ZERO rather than a `=0` plural branch, and
    // the catalogue's parity test is why: `icuArgs` there matches the
    // first token inside any `{...}`, so a branch body beginning with a
    // WORD reads as an ICU argument name and "no"/"inga" fail as a
    // mismatched argument between locales. Every plural in this
    // catalogue therefore starts its branches with a digit or `#`. The
    // branch belongs in the action anyway: "no tasks came back" is a
    // different thing to say, not a different number.
    const said =
      result.releasedTasks === 0 ? t("accessRevokedNone") : t("accessRevoked", { count: result.releasedTasks });
    return alsoCancelled(said, result.cancelledLinks, "linksCancelled");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

/**
 * An ABSENT field is "not submitted", never "erase this" (WORKLIST
 * hazard H1). `updateContact` already treats its patch as partial —
 * `"name" in patch` — so the guard belongs here, in the same shape
 * `updateClientCardAction` uses. Without it a form that ever posts a
 * subset of its fields silently wipes the other four.
 */
export async function updateContactAction(formData: FormData): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  const contactId = uuid.safeParse(formData.get("contactId"));
  if (!clientId.success || !contactId.success) return invalid();
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const patch: Parameters<typeof updateContact>[2] = {};
  if (has(formData, "name")) patch.name = field(formData, "name") ?? "";
  if (has(formData, "email")) patch.email = field(formData, "email") ?? "";
  if (has(formData, "title")) patch.title = field(formData, "title");
  if (has(formData, "phone")) patch.phone = field(formData, "phone");
  if (has(formData, "portalProfile")) {
    patch.portalProfile = profileOf(field(formData, "portalProfile"));
  }
  const r = await runForm(path(clientId.data, "/contacts"), async () => {
    await updateContact(ctx, contactId.data, patch);
    return tCommon("saved");
  });
  if (r.ok) revalidatePath(path(clientId.data, "/contacts"));
  return r;
}

/** The language the portal and our mails greet this person in (slice 151): one click in the row's menu. */
export async function setContactLanguageAction(clientId: string, contactId: string, language: "sv" | "en"): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(contactId).success) return invalid();
  if (language !== "sv" && language !== "en") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const r = await runForm(path(clientId, "/contacts"), async () => {
    await updateContact(ctx, contactId, { locale: language });
    return t(`language.set.${language}`);
  });
  if (r.ok) revalidatePath(path(clientId, "/contacts"));
  return r;
}

export async function deleteContactAction(clientId: string, contactId: string): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(contactId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.contacts");
  const r = await runForm(path(clientId, "/contacts"), async () => {
    await deleteContact(ctx, contactId);
    return t("removed");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

// ── Projects tab: inline create ─────────────────────────────────────

export async function createClientProjectAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  if (!clientId.success) return invalid();
  const ctx = await ctxOf();
  // The /projects row's body — a template too (slice 124).
  const r = await runForm(path(clientId.data, "/projects"), () => createProjectFromForm(ctx, clientId.data, formData));
  if (r.ok) {
    revalidatePath(path(clientId.data), "layout");
    revalidatePath("/projects");
  }
  return r;
}

// ── Services (records) ──────────────────────────────────────────────

const KINDS = ["ONE_TIME", "RECURRING"] as const;
const INTERVALS = ["MONTHLY", "QUARTERLY", "YEARLY"] as const;

const kindOf = (raw: string | null) => KINDS.find((k) => k === raw) ?? null;
const intervalOf = (raw: string | null) => INTERVALS.find((i) => i === raw) ?? null;

export async function createServiceAction(
  _prev: FormResult | null,
  formData: FormData,
): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  // Slice 113: a malformed date is refused, never read as "no date".
  const renewsAt = strictDateField(formData, "renewsAt");
  const endsAt = strictDateField(formData, "endsAt");
  if (!clientId.success || renewsAt === undefined || endsAt === undefined) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.services");
  const kind = kindOf(field(formData, "kind")) ?? "ONE_TIME";
  const billingInterval = intervalOf(field(formData, "billingInterval"));
  // The form asks the interval and the renewal date for a recurring agreement
  // only. A post where the two disagree is one whose kind select had fallen
  // back to its first option: a ONE-TIME agreement was saved as a monthly one,
  // and would have been invoiced every month.
  if (kind === "RECURRING" ? billingInterval === null : billingInterval !== null || renewsAt !== null) return invalid();
  const projectRaw = field(formData, "projectId");
  const projectId = projectRaw && uuid.safeParse(projectRaw).success ? projectRaw : null;
  const name = field(formData, "name") ?? "";
  const r = await runForm(path(clientId.data), async () => {
    await createService(ctx, {
      clientId: clientId.data,
      projectId,
      name,
      kind,
      billingInterval,
      priceExVat: field(formData, "priceExVat"),
      currency: field(formData, "currency"),
      renewsAt,
      endsAt,
    });
    return t("added", { name: name.trim() });
  });
  // "layout": services are rendered on the Agreements tab (2T), not the overview path.
  if (r.ok) revalidatePath(path(clientId.data), "layout");
  return r;
}

/**
 * An agreement's read-first row (slice 113): only the field the form posted is
 * patched (`has`), a malformed date or an unknown interval is refused, and the
 * service audits what changed. The row used to post every field, and put back
 * what the page was drawn with: a renewal date the job has moved on since, an
 * end date the row's menu wrote.
 * The KIND is not editable here (set when the agreement is added — the
 * code review's low: a select saving on change would clear a recurring
 * agreement's date on one keystroke), so a posted `kind` is ignored.
 */
export async function updateAgreementAction(formData: FormData): Promise<FormResult> {
  const clientId = uuid.safeParse(formData.get("clientId"));
  const serviceId = uuid.safeParse(formData.get("serviceId"));
  const renewsAt = strictDateField(formData, "renewsAt");
  const endsAt = strictDateField(formData, "endsAt");
  const interval = has(formData, "billingInterval") ? intervalOf(field(formData, "billingInterval")) : undefined;
  if (!clientId.success || !serviceId.success || renewsAt === undefined || endsAt === undefined || interval === null) {
    return invalid();
  }
  const ctx = await ctxOf();
  const tCommon = await getTranslations("common");
  const patch: { -readonly [K in keyof ServicePatch]: ServicePatch[K] } = {};
  if (has(formData, "name")) patch.name = field(formData, "name") ?? "";
  if (interval !== undefined) patch.billingInterval = interval;
  if (has(formData, "priceExVat")) patch.priceExVat = field(formData, "priceExVat");
  if (has(formData, "currency")) patch.currency = field(formData, "currency");
  if (has(formData, "renewsAt")) patch.renewsAt = renewsAt;
  if (has(formData, "endsAt")) patch.endsAt = endsAt;
  const r = await runForm(path(clientId.data), async () => {
    await updateService(ctx, serviceId.data, patch);
    return tCommon("saved");
  });
  if (r.ok) revalidatePath(path(clientId.data), "layout");
  return r;
}

/**
 * "Invoice each renewal" on or off (slice 113b, C88 (e)) — `service:edit`,
 * audited in `service.updated` with its old and new value.
 */
export async function setAgreementInvoicingAction(clientId: string, serviceId: string, on: boolean): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(serviceId).success || typeof on !== "boolean") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.services.invoicing");
  const r = await runForm(path(clientId), async () => {
    await updateService(ctx, serviceId, { invoiceRenewals: on });
    return on ? t("turnedOn") : t("turnedOff");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

/** Pause a running agreement, or let a paused one run again (slice 113): one click each way. */
export async function setAgreementRunningAction(clientId: string, serviceId: string, running: boolean): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(serviceId).success || typeof running !== "boolean") return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.services.row");
  const r = await runForm(path(clientId), async () => {
    await setAgreementRunning(ctx, serviceId, running);
    return running ? t("resumed") : t("paused");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

export async function endServiceAction(clientId: string, serviceId: string): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(serviceId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.services");
  const r = await runForm(path(clientId), async () => {
    await endService(ctx, serviceId);
    return t("ended");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

export async function deleteServiceAction(clientId: string, serviceId: string): Promise<FormResult> {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(serviceId).success) return invalid();
  const ctx = await ctxOf();
  const t = await getTranslations("clients.services");
  const r = await runForm(path(clientId), async () => {
    await deleteService(ctx, serviceId);
    return t("deleted");
  });
  if (r.ok) revalidatePath(path(clientId), "layout");
  return r;
}

import { appUrl } from "@/config";
import { isNotificationKind, type NotificationKind } from "./catalog";
import { clientMailSubject, isClientTemplate, uuidParam, type ClientTemplateKey } from "./client-templates";
import { MEMBER_DIGEST_MAIL, renderMemberDigest } from "./digest";
import { openNotificationPath } from "./open-path";
import { REPLY_ADDRESS_CHANGED_MAIL } from "./reply-address-mail-key";
import { COMPANY_CHANGED_MAIL } from "./company-mail-key";
import { INVOICE_DETAILS_CHANGED_MAIL } from "./invoice-details-mail-key";
import { INVOICE_PAY_LINK_ISSUED_MAIL } from "./invoice-pay-link-mail-key";
import { INTEGRATION_CONNECTED_MAIL, INTEGRATION_DISCONNECTED_MAIL, INTEGRATION_MAIL_KEYS } from "./integration-mail-keys";
import { DOOR_ALARM_MEMBER_MAIL } from "./door-alarm-mail-keys";
import { MEMBER_INVITED_MAIL, MEMBER_JOINED_MAIL, MEMBER_MAIL_KEYS } from "./member-mail-keys";
import { SEALED_MEMBER_MAIL } from "./sealed-mail-keys";
import { VAULT_EXPORTED_MAIL } from "./vault-export-mail-key";
import { WEEKLY_REMINDER_KIND } from "./weekly-reminder";

/**
 * Minimal email rendering — deliberately tiny: emails carry LINKS, not
 * data (ARC-09). Subject/body are generic per template + locale; the
 * deep link is built from ids in `params`. Proper templating (digests,
 * rich bodies) is Phase 5; adding a template here without both locales
 * is a type error.
 *
 * THE TEAM'S MAIL, which is from Fortleva. A client's people are written to by
 * the agency, in its own name: `./client-templates.ts` (slice 151).
 *
 * A TEMPLATE KEY IS NOT A NOTIFICATION KIND, and this file is where the
 * two part company. `EmailOutbox.kind` is documented in the schema as a
 * *template key*: every notification kind that mails has one, but a
 * template may also exist for mail that no fan-out produces — the 2T
 * weekly self-reminder (D6) is addressed to one person who asked for
 * it, has no actor, no entity and no inbox row, and is enqueued
 * straight into the outbox. Until now the outbox worker treated an
 * unknown *notification kind* as a dead letter, which would have killed
 * exactly that mail; `isEmailTemplate` is the check it needs instead.
 */

type Copy = { readonly subject: string; readonly body: string };

/** Templates that are not also a fan-out kind. */
const EXTRA_TEMPLATES = [
  WEEKLY_REMINDER_KIND,
  ...Object.values(SEALED_MEMBER_MAIL),
  VAULT_EXPORTED_MAIL,
  DOOR_ALARM_MEMBER_MAIL,
  MEMBER_DIGEST_MAIL,
  REPLY_ADDRESS_CHANGED_MAIL,
  COMPANY_CHANGED_MAIL,
  INVOICE_DETAILS_CHANGED_MAIL,
  INVOICE_PAY_LINK_ISSUED_MAIL,
  ...INTEGRATION_MAIL_KEYS,
  ...MEMBER_MAIL_KEYS,
] as const;

export type MemberTemplateKey = NotificationKind | (typeof EXTRA_TEMPLATES)[number];
export type EmailTemplateKey = MemberTemplateKey | ClientTemplateKey;

const COPY: Record<MemberTemplateKey, Record<"en" | "sv", Copy>> = {
  "work_item.assigned": {
    en: { subject: "You were given a task", body: "You were given a task in Fortleva." },
    sv: { subject: "Du har fått en uppgift", body: "Du har fått en uppgift i Fortleva." },
  },
  "comment.mentioned": {
    en: { subject: "You were mentioned", body: "You were mentioned in a comment in Fortleva." },
    sv: { subject: "Du omnämndes", body: "Du omnämndes i en kommentar i Fortleva." },
  },
  "work_item.commented": {
    en: { subject: "New comment", body: "A task you follow has a new comment." },
    sv: { subject: "Ny kommentar", body: "En uppgift du följer har en ny kommentar." },
  },
  "work_item.request_received": {
    en: { subject: "A client sent a request", body: "A client sent a request through the portal. It is waiting for your answer among the project's requests." },
    sv: { subject: "En kund har skickat en förfrågan", body: "En kund har skickat en förfrågan via portalen. Den väntar på svar bland projektets förfrågningar." },
  },
  "work_item.completed_by_contact": {
    en: {
      subject: "A client marked their task as done",
      body: "A client says they have finished a task you gave them. It is waiting for you to check.",
    },
    sv: {
      subject: "En kund har markerat sin uppgift som klar",
      body: "En kund uppger att de har slutfört en uppgift som ni har gett dem. Den väntar på att ni kontrollerar den.",
    },
  },
  "work_item.client_commented": {
    en: {
      subject: "A client commented on a task",
      body: "A client wrote a comment on a task through the portal. Open the task to read it and reply.",
    },
    sv: {
      subject: "En kund har kommenterat en uppgift",
      body: "En kund har skrivit en kommentar på en uppgift via portalen. Öppna uppgiften för att läsa den och svara.",
    },
  },
  "file.client_sent": {
    en: {
      subject: "A client sent you files",
      body: "A client sent you files through the portal. Open them to see what they are.",
    },
    sv: {
      subject: "En kund har skickat filer till er",
      body: "En kund har skickat filer till er via portalen. Öppna dem för att se vad det är.",
    },
  },
  "approval.decided": {
    en: {
      subject: "A client answered a request for approval",
      body: "A client has approved, or asked for changes to, something you asked them about. Open the project to see their answer.",
    },
    sv: {
      subject: "En kund har svarat på en begäran om godkännande",
      body: "En kund har godkänt, eller bett om ändringar i, något ni bad dem godkänna. Öppna projektet för att se svaret.",
    },
  },
  "budget.threshold_reached": {
    en: { subject: "A project's budget has passed a limit you set", body: "A project's budget in Fortleva has passed one of the limits you set for it." },
    sv: { subject: "Ett projekts budget har passerat en gräns som ni har satt", body: "Ett projekts budget i Fortleva har passerat en av de gränser som ni har satt för den." },
  },
  // Slice 113b: never mailed (COALESCED, no `email` — C88 (d)); every kind
  // still carries its copy.
  "invoice.renewal_drafted": {
    en: { subject: "A renewal invoice is ready to check", body: "Fortleva drafted an invoice for a client's agreements that renew soon. Check it, then issue it." },
    sv: {
      subject: "En förnyelsefaktura väntar på granskning",
      body: "Fortleva har gjort ett fakturautkast för en kunds avtal som snart förnyas. Granska det och utfärda det sedan.",
    },
  },
  // Slice 120: never mailed (COALESCED, no `email` — C96 (c)); every kind
  // still carries its copy.
  "report.drafted": {
    en: { subject: "A monthly report is drafted and waiting", body: "Fortleva drafted a client's monthly report. Read it, add your words if you like, then publish it." },
    sv: {
      subject: "Ett utkast till en månadsrapport väntar",
      body: "Fortleva har gjort ett utkast till en kunds månadsrapport. Läs det, lägg till era egna ord om ni vill och publicera det sedan.",
    },
  },
  // Phase 4 slice 114c (C89 (c), (e), C90) — sending to Fortnox stopped:
  // once per breakage, then every Monday while it lasts. To the owners as
  // their level allows. LINKS, NOT DATA: neither the company, the entry, the
  // kind of stop nor Fortnox's words — the Bookkeeping page says them (S8).
  // NEUTRAL on purpose (the code review's M1): a stop may be an entry Fortnox
  // refused, or only an invoice's PDF that never attached while the entries
  // themselves went on — "Fortnox stopped taking your entries" would be false.
  "integration.fortnox_stopped": {
    en: {
      subject: "Sending to Fortnox needs your attention",
      body: "Fortleva couldn't send everything to Fortnox — an entry, or an invoice's PDF. Nothing is lost: see what and why on the Bookkeeping page.",
    },
    sv: {
      subject: "Överföringen till Fortnox behöver åtgärdas",
      body: "Fortleva kunde inte skicka allt till Fortnox – en verifikation eller en fakturas pdf. Inget går förlorat: se vad och varför på sidan Bokföring.",
    },
  },
  "integration.fortnox_still_stopped": {
    en: {
      subject: "Sending to Fortnox still needs your attention",
      body: "Something still isn't reaching Fortnox, so your books there may be falling behind. See what and why on the Bookkeeping page.",
    },
    sv: {
      subject: "Överföringen till Fortnox behöver fortfarande åtgärdas",
      body: "Något når fortfarande inte Fortnox, så bokföringen där kan släpa efter. Se vad och varför på sidan Bokföring.",
    },
  },
  // Never mailed (COALESCED, no `email` — C90 (b)); every kind still carries its copy.
  "integration.fortnox_restored": {
    en: {
      subject: "Sending to Fortnox works again",
      body: "Fortleva sends to Fortnox again, and anything that was waiting follows.",
    },
    sv: {
      subject: "Överföringen till Fortnox fungerar igen",
      body: "Fortleva skickar till Fortnox igen, och det som har väntat följer efter.",
    },
  },
  // Slice 146: never mailed (COALESCED, no `email`): a mail about mails that
  // cannot be sent would be one more of them. Every kind still carries its copy.
  "mail.given_up": {
    en: {
      subject: "Some emails could not be sent",
      body: "Fortleva has given up trying to send some of your workspace's emails. See which, and send them again, in Fortleva under Settings, Workspace.",
    },
    sv: {
      subject: "Några mejl kunde inte skickas",
      body: "Fortleva har slutat försöka skicka några av er arbetsytas mejl. Se vilka, och skicka dem igen, i Fortleva under Inställningar, Arbetsyta.",
    },
  },
  // Phase 3V slice 89 — the renewal reminders. LINKS, NOT DATA, as every
  // mail here: no asset, agreement, client or login is named, and the
  // count and the days stay in the inbox, which renders them under the
  // reader's own principal.
  "expiration.asset_due": {
    en: {
      subject: "A renewal is coming up",
      body: "A domain, certificate, licence or other service your agency looks after for a client is due for renewal soon. Open it to check the date.",
    },
    sv: {
      subject: "En förnyelse närmar sig",
      body: "En domän, ett certifikat, en licens eller en annan tjänst som ni sköter åt en kund ska snart förnyas. Öppna den för att se datumet.",
    },
  },
  "expiration.agreement_ending": {
    en: {
      subject: "An agreement is ending",
      body: "An agreement with a client ends soon. Decide whether to extend it.",
    },
    sv: {
      subject: "Ett avtal löper ut",
      body: "Ett avtal med en kund upphör snart. Bestäm om det ska förlängas.",
    },
  },
  "expiration.contract_ending": {
    en: {
      subject: "A contract is ending",
      body: "A signed contract with a client ends soon. Decide whether to renew it.",
    },
    sv: {
      subject: "Ett kontrakt löper ut",
      body: "Ett undertecknat kontrakt med en kund upphör snart. Bestäm om det ska förnyas.",
    },
  },
  "expiration.logins_expiring": {
    en: {
      subject: "Logins are expiring",
      body: "Some logins you can open expire soon. See which in Fortleva, under Logins.",
    },
    sv: {
      subject: "Inloggningar går ut",
      body: "Några inloggningar som du kan öppna går snart ut. Se vilka i Fortleva, under Inloggningar.",
    },
  },
  // Phase 3V slice 96 — a client handed a login over through the portal.
  // LINKS, NOT DATA: neither the client nor the login is named; the inbox
  // names the client under the reader's own principal.
  "credential.submitted": {
    en: {
      subject: "A client sent you a login",
      body: "A client handed a login over through the portal. Only your team can see it. It is in Fortleva, under Logins.",
    },
    sv: {
      subject: "En kund har skickat en inloggning",
      body: "En kund har lämnat över en inloggning via portalen. Bara ert team kan se den. Den finns i Fortleva, under Inloggningar.",
    },
  },
  // Phase 3V slice 98 — the contact asked for a login pressed "We don't
  // have this" (C66 (c)). LINKS, NOT DATA: neither the client nor what was
  // asked is named; the Logins tab it opens lists the ask and the client's
  // note, behind the vault's door.
  "credential.ask_declined": {
    en: {
      subject: "A client can't send a login you asked for",
      body: "A client says they don't have a login your team asked them for, and may have left a note. Read it in Fortleva, under Logins.",
    },
    sv: {
      subject: "En kund kan inte skicka en inloggning ni bad om",
      body: "En kund säger att de inte har en inloggning som ert team bad dem om, och kan ha lämnat en kommentar. Läs den i Fortleva, under Inloggningar.",
    },
  },
  // Phase 3V slice 93 — a client's ask to open their SEALED logins
  // (`sealed-mail-keys.ts`). Security notices, sent whatever the reader's
  // email level; LINKS, NOT DATA — no client, login or reason is named.
  [SEALED_MEMBER_MAIL.asked]: {
    en: {
      subject: "A client asked to open their sealed logins",
      body: "A client asked to open the logins your agency keeps sealed for them. Approve or deny the request in Fortleva. If nobody answers, the client can open them after the waiting period.",
    },
    sv: {
      subject: "En kund vill öppna sina förseglade inloggningar",
      body: "En kund har bett att få öppna de inloggningar som ni håller förseglade åt dem. Godkänn eller avslå begäran i Fortleva. Om ingen svarar kan kunden öppna dem när väntetiden har gått.",
    },
  },
  [SEALED_MEMBER_MAIL.reminder]: {
    en: {
      subject: "Reminder: a client is waiting for an answer",
      body: "Nobody has answered a client's request to open the logins your agency keeps sealed for them. If nobody answers, the client can open them after the waiting period. Approve or deny the request in Fortleva.",
    },
    sv: {
      subject: "Påminnelse: en kund väntar på svar",
      body: "Ingen har svarat på en kunds begäran om att öppna de inloggningar som ni håller förseglade åt dem. Om ingen svarar kan kunden öppna dem när väntetiden har gått. Godkänn eller avslå begäran i Fortleva.",
    },
  },
  [SEALED_MEMBER_MAIL.confirmable]: {
    en: {
      subject: "A client can now open their sealed logins",
      body: "Nobody answered a client's request to open the logins your agency keeps sealed for them within the waiting period. The client can now confirm it, and the logins open 48 hours after they do. You can still approve or deny the request in Fortleva.",
    },
    sv: {
      subject: "En kund kan nu öppna sina förseglade inloggningar",
      body: "Ingen svarade inom väntetiden på en kunds begäran om att öppna de inloggningar som ni håller förseglade åt dem. Kunden kan nu bekräfta den, och inloggningarna öppnas 48 timmar efter det. Ni kan fortfarande godkänna eller avslå begäran i Fortleva.",
    },
  },
  [SEALED_MEMBER_MAIL.opening]: {
    en: {
      subject: "A client's sealed logins open soon",
      body: "A client confirmed their request to open the logins your agency keeps sealed for them. They open 48 hours after the confirmation unless someone denies the request first. Approve or deny it in Fortleva.",
    },
    sv: {
      subject: "En kunds förseglade inloggningar öppnas snart",
      body: "En kund har bekräftat sin begäran om att öppna de inloggningar som ni håller förseglade åt dem. De öppnas 48 timmar efter bekräftelsen om ingen avslår begäran innan dess. Godkänn eller avslå den i Fortleva.",
    },
  },
  [SEALED_MEMBER_MAIL.confirmed]: {
    en: {
      subject: "A client's sealed logins open within 48 hours",
      body: "Nobody answered a client's request to open the logins your agency keeps sealed for them, and the client has now confirmed it. They open 48 hours after the confirmation unless someone denies the request before then.",
    },
    sv: {
      subject: "En kunds förseglade inloggningar öppnas inom 48 timmar",
      body: "Ingen svarade på en kunds begäran om att öppna de inloggningar som ni håller förseglade åt dem, och nu har kunden bekräftat den. De öppnas 48 timmar efter bekräftelsen om ingen avslår begäran innan dess.",
    },
  },
  [SEALED_MEMBER_MAIL.opened]: {
    en: {
      subject: "A client's sealed logins were opened",
      body: "The logins your agency keeps sealed for a client were opened to the client, for 7 days. Every look is logged. Once they have locked again, change those passwords.",
    },
    sv: {
      subject: "En kunds förseglade inloggningar har öppnats",
      body: "De inloggningar som ni håller förseglade åt en kund har öppnats för kunden, i 7 dagar. Varje visning loggas. Byt lösenorden när de har låsts igen.",
    },
  },
  // Phase 3V slice 95 — somebody exported logins (C63 (b); `vault-export-
  // mail-key.ts`). A security notice to every holder of `credential:export`,
  // the exporter included, whatever their email level; LINKS, NOT DATA — no
  // name, count or client: the exports page says who, how many and when.
  [VAULT_EXPORTED_MAIL]: {
    en: {
      subject: "Logins were exported from your workspace",
      body: "Someone in your workspace exported logins, with their passwords in plain text. See who and when in Fortleva. If you did not expect this, change those passwords.",
    },
    sv: {
      subject: "Inloggningar har exporterats från er arbetsyta",
      body: "Någon i er arbetsyta har exporterat inloggningar, med lösenorden i klartext. Se vem och när i Fortleva. Om ni inte väntade er detta, byt de lösenorden.",
    },
  },
  // Phase 3V slice 99 — the client's door's alarm (C67 (b), (c);
  // `door-alarm-mail-keys.ts`), to the owners: a security notice, sent
  // whatever their email level. The client person's own is a client's mail.
  // LINKS, NOT DATA — no client, person, login or attempt is named. The
  // kind's own copy below is never mailed (`contact.logins_alarm` has no
  // `email` block — the notice IS its mail); it is here because every kind
  // must have copy.
  [DOOR_ALARM_MEMBER_MAIL]: {
    en: {
      subject: "Someone keeps failing to open a client's logins",
      body: "Someone signed in to a client's portal account kept getting the password or the emailed code wrong on the logins page. It may not be that person. See who in Fortleva, and pause their portal access if you need to.",
    },
    sv: {
      subject: "Någon misslyckas upprepade gånger med att öppna en kunds inloggningar",
      body: "Någon som är inloggad på en kunds portalkonto har upprepade gånger angett fel lösenord eller fel kod från e-posten på sidan med inloggningar. Det kanske inte är den personen. Se vem i Fortleva och pausa personens tillgång till portalen om det behövs.",
    },
  },
  "contact.logins_alarm": {
    en: {
      subject: "Someone keeps failing to open a client's logins",
      body: "Someone signed in to a client's portal account kept getting the answers wrong on the logins page.",
    },
    sv: {
      subject: "Någon misslyckas upprepade gånger med att öppna en kunds inloggningar",
      body: "Någon som är inloggad på en kunds portalkonto har upprepade gånger svarat fel på sidan med inloggningar.",
    },
  },
  // Phase 5 slice 100 — a member's summary (C68 (b), (e); `digest.ts`). The
  // real mail is `renderMemberDigest`, from counts the outbox takes at send;
  // this copy is only what renders if those counts arrive empty, which the
  // outbox SKIPS before rendering — kept because every template has copy.
  [MEMBER_DIGEST_MAIL]: {
    en: {
      subject: "Fortleva: new updates in your inbox",
      body: "There is news in your Fortleva inbox. Open it to see what is new.",
    },
    sv: {
      subject: "Fortleva: nya uppdateringar i din inkorg",
      body: "Det finns nytt i din inkorg i Fortleva. Öppna den för att se vad som är nytt.",
    },
  },
  // Phase 5 slice 100 — a new reply address was confirmed (C68 (i);
  // `reply-address-mail-key.ts`). A security notice to every owner, whatever
  // their level; LINKS, NOT DATA — the address is not in it.
  [REPLY_ADDRESS_CHANGED_MAIL]: {
    en: {
      subject: "Your workspace's reply address was changed",
      body: "Replies to your workspace's emails — from your team and your clients — now go to a new address. See it in Fortleva, under Settings, Workspace. If you did not expect this, change it there.",
    },
    sv: {
      subject: "Svarsadressen för er arbetsyta har ändrats",
      body: "Svar på arbetsytans e-post – från ert team och era kunder – går nu till en ny adress. Se den i Fortleva under Inställningar, Arbetsyta. Om ni inte väntade er detta, ändra den där.",
    },
  },
  // Slice 151 — the workspace's name or its privacy page, as its clients read
  // them, changed (C119 (a); `company-mail-key.ts`). A security notice to every
  // owner, whatever their level; LINKS, NOT DATA — neither is in it.
  [COMPANY_CHANGED_MAIL]: {
    en: {
      subject: "Your company's name or privacy page was changed",
      body: "The company name your clients see, or the privacy page their portal links to, was changed. See what it is now, and who changed it, in Fortleva under Settings, Workspace. If you did not expect this, change it back there.",
    },
    sv: {
      subject: "Ert företagsnamn eller er integritetssida har ändrats",
      body: "Företagsnamnet som era kunder ser, eller integritetssidan som deras portal länkar till, har ändrats. Se vad det är nu, och vem som ändrade det, i Fortleva under Inställningar, Arbetsyta. Om ni inte väntade er detta, ändra tillbaka där.",
    },
  },
  // Phase 4 slice 107 — what the invoices say about the workspace changed:
  // the company details, the bank details or the note on every invoice (C75
  // (h)–(j); `invoice-details-mail-key.ts`). A security notice to every owner,
  // whatever their level; LINKS, NOT DATA — nothing of the details is in it.
  [INVOICE_DETAILS_CHANGED_MAIL]: {
    en: {
      subject: "The details on your invoices were changed",
      body: "The company details, bank details or note printed on your workspace's invoices were changed. See what they are now, and who changed them, in Fortleva under Settings, Invoicing. If you did not expect this, check them before you send another invoice.",
    },
    sv: {
      subject: "Uppgifterna på era fakturor har ändrats",
      body: "Företagsuppgifterna, bankuppgifterna eller meddelandet som skrivs ut på arbetsytans fakturor har ändrats. Se vad de är nu, och vem som ändrade dem, i Fortleva under Inställningar, Fakturering. Om ni inte väntade er detta, kontrollera dem innan ni skickar nästa faktura.",
    },
  },
  // Phase 4 slice 109 — an invoice ISSUED WITH A PAY NOW LINK (C79 (g);
  // `invoice-pay-link-mail-key.ts`). A security notice to every owner,
  // whatever their level; LINKS, NOT DATA — neither the link nor the amount.
  [INVOICE_PAY_LINK_ISSUED_MAIL]: {
    en: {
      subject: "An invoice was issued with a Pay now link",
      body: "An invoice in your workspace was issued with a Pay now link — the client can pay it through that Stripe or PayPal page. Open the invoice to see the link and who issued it. If you did not expect this, check that the link goes to your own account before the client pays.",
    },
    sv: {
      subject: "En faktura utfärdades med en betallänk",
      body: "En faktura i er arbetsyta utfärdades med en betallänk – kunden kan betala den via den sidan hos Stripe eller PayPal. Öppna fakturan för att se länken och vem som utfärdade den. Om ni inte väntade er detta, kontrollera att länken går till ert eget konto innan kunden betalar.",
    },
  },
  // Phase 4 slice 114 — the workspace CONNECTED TO, or DISCONNECTED FROM, its
  // Fortnox company (C89 (d); `integration-mail-keys.ts`). Security notices
  // to every owner, whatever their level; LINKS, NOT DATA — no company named.
  [INTEGRATION_CONNECTED_MAIL]: {
    en: {
      subject: "Your workspace was connected to Fortnox",
      body: "Your workspace was connected to a Fortnox company. From the next night on, Fortleva books your invoices' entries there by itself. See which company, and who connected it, in Fortleva under Settings, Invoicing. If you did not expect this, disconnect it there now.",
    },
    sv: {
      subject: "Er arbetsyta har kopplats till Fortnox",
      body: "Er arbetsyta har kopplats till ett företag i Fortnox. Från och med nästa natt bokför Fortleva era fakturors verifikationer där av sig självt. Se vilket företag, och vem som kopplade det, i Fortleva under Inställningar, Fakturering. Om ni inte väntade er detta, koppla bort det där nu.",
    },
  },
  [INTEGRATION_DISCONNECTED_MAIL]: {
    en: {
      subject: "Your workspace was disconnected from Fortnox",
      body: "Your workspace was disconnected from its Fortnox company. Fortleva no longer books your invoices' entries there. See who disconnected it in Fortleva under Settings, Invoicing.",
    },
    sv: {
      subject: "Er arbetsyta har kopplats bort från Fortnox",
      body: "Er arbetsyta har kopplats bort från sitt företag i Fortnox. Fortleva bokför inte längre era fakturors verifikationer där. Se vem som kopplade bort den i Fortleva under Inställningar, Fakturering.",
    },
  },
  // Slice 144 — who can get into the workspace (`member-mail-keys.ts`): an
  // invitation to a role with protected powers, and somebody who joined.
  // Security notices to every owner; LINKS, NOT DATA — neither says who.
  [MEMBER_INVITED_MAIL]: {
    en: {
      subject: "Someone was invited to a role that can do a lot",
      body: "Someone was invited to your workspace, to a role that can do a lot there. See who, the role and who invited them in Fortleva, under Settings, Members. If you did not expect this, cancel the invitation there.",
    },
    sv: {
      subject: "Någon har bjudits in till en roll som får göra mycket",
      body: "Någon har bjudits in till er arbetsyta, till en roll som får göra mycket där. Se vem, vilken roll och vem som bjöd in i Fortleva under Inställningar, Medlemmar. Om ni inte väntade er detta, dra tillbaka inbjudan där.",
    },
  },
  [MEMBER_JOINED_MAIL]: {
    en: {
      subject: "Someone joined your workspace",
      body: "Someone accepted an invitation and can now sign in to your workspace. See who, and which roles they have, in Fortleva under Settings, Members. If you did not expect this, suspend them there.",
    },
    sv: {
      subject: "Någon har gått med i er arbetsyta",
      body: "Någon har accepterat en inbjudan och kan nu logga in i er arbetsyta. Se vem, och vilka roller personen har, i Fortleva under Inställningar, Medlemmar. Om ni inte väntade er detta, stäng av personen där.",
    },
  },
  // Phase 5 slice 102 — a project's progress update is due today (C70).
  // LINKS, NOT DATA: neither the project nor its client is named; the inbox
  // names the project under the reader's own principal. The late reminders'
  // copy is `UPDATE_LATE_COPY` below, chosen by `params.late`.
  "project_update.due": {
    en: {
      subject: "A project update is due today",
      body: "A project you look after is due a progress update today. Open its Updates tab to write it.",
    },
    sv: {
      subject: "En projektuppdatering ska skrivas i dag",
      body: "Ett projekt du ansvarar för ska ha en lägesuppdatering i dag. Öppna fliken Uppdateringar i projektet för att skriva den.",
    },
  },
  // Slice 135 (C112 (d)) — INBOX ONLY: the kind names no `email`, so this copy
  // is never mailed; the record wants one per kind (`COPY`'s type). LINKS, NOT
  // DATA, as the reminder above.
  "project_update.schedule_failed": {
    en: {
      subject: "A scheduled update couldn't go out",
      body: "A scheduled progress update was not published. It is still there as a draft — open the project's Updates tab to publish or schedule it again.",
    },
    sv: {
      subject: "En schemalagd uppdatering kunde inte publiceras",
      body: "En schemalagd lägesuppdatering publicerades inte. Den finns kvar som utkast — öppna fliken Uppdateringar i projektet för att publicera eller schemalägga den igen.",
    },
  },
  // Phase 4 slice 112b2 — the client's signer decided a contract: to its sender
  // (C85 (a)), or to the owners when the sender has left (C85 (f)) — so the
  // copy says "a contract", never "you sent". LINKS, NOT DATA: neither the
  // contract nor the client is named; the inbox names them under the reader's
  // own principal.
  "contract.signed": {
    en: {
      subject: "A client signed a contract",
      body: "A client has signed a contract your workspace sent them for signature. Open it to see the signatures and download the signed copy.",
    },
    sv: {
      subject: "En kund har skrivit under ett kontrakt",
      body: "En kund har skrivit under ett kontrakt som ni skickade till dem för underskrift. Öppna det för att se underskrifterna och ladda ner det undertecknade exemplaret.",
    },
  },
  "contract.declined": {
    en: {
      subject: "A client declined a contract",
      body: "A client has declined a contract your workspace sent them for signature, and may have said why. Open it to read their answer.",
    },
    sv: {
      subject: "En kund har tackat nej till ett kontrakt",
      body: "En kund har tackat nej till ett kontrakt som ni skickade till dem för underskrift, och kan ha skrivit varför. Öppna det för att läsa svaret.",
    },
  },
  "time.weekly_reminder": {
    en: {
      subject: "Your weekly time reminder",
      body: "You asked Fortleva to remind you once a week to check your hours. Open your week and fill in anything that is missing.",
    },
    sv: {
      subject: "Din veckopåminnelse om tid",
      body: "Du har bett Fortleva påminna dig en gång i veckan om att se över dina timmar. Öppna veckan och fyll i det som saknas.",
    },
  },
};

/**
 * A progress-update reminder once the update is LATE (slice 102): the same
 * mail, saying so. `params.late` is the job's own flag, never a person's —
 * anything but "1" reads as due today.
 */
const UPDATE_LATE_COPY: Record<"en" | "sv", Copy> = {
  en: {
    subject: "A project update is late",
    body: "A project you look after was due a progress update and none has been published yet. Open its Updates tab to write it.",
  },
  sv: {
    subject: "En projektuppdatering är försenad",
    body: "Ett projekt du ansvarar för skulle ha haft en lägesuppdatering, och ingen har publicerats ännu. Öppna fliken Uppdateringar i projektet för att skriva den.",
  },
};

const isMemberTemplate = (key: string): key is MemberTemplateKey =>
  isNotificationKind(key) || (EXTRA_TEMPLATES as readonly string[]).includes(key);
/** Does this build know such a mail, the team's or a client's? */
export const isEmailTemplate = (key: string): key is EmailTemplateKey => isMemberTemplate(key) || isClientTemplate(key);

/** Where each template sends the reader. Item-scoped kinds deep-link to
 * the peek when `params` names one; everything else has one home. */
const linkFor = (
  key: MemberTemplateKey,
  params: Readonly<Record<string, unknown>> | null,
): URL => {
  if (key === "time.weekly_reminder") return new URL("/time", appUrl);
  if (key === MEMBER_DIGEST_MAIL) return new URL("/inbox", appUrl);
  if (key === REPLY_ADDRESS_CHANGED_MAIL || key === COMPANY_CHANGED_MAIL) return new URL("/settings/preferences", appUrl);
  if (key === INVOICE_DETAILS_CHANGED_MAIL) return new URL("/settings/invoicing", appUrl);
  if (key === MEMBER_INVITED_MAIL || key === MEMBER_JOINED_MAIL) return new URL("/members", appUrl);
  // The Fortnox connection (slice 114): its card on Settings → Invoicing.
  if (key === INTEGRATION_CONNECTED_MAIL || key === INTEGRATION_DISCONNECTED_MAIL) return new URL("/settings/invoicing#fortnox", appUrl);
  // Fortnox stopped, or works again (slice 114c): the Bookkeeping page, which
  // says which entry and why — every receiver is an owner, whom it opens for.
  if (key === "integration.fortnox_stopped" || key === "integration.fortnox_still_stopped" || key === "integration.fortnox_restored") {
    return new URL("/invoices/bookkeeping", appUrl);
  }
  if (key === "mail.given_up") return new URL("/settings/preferences#unsent", appUrl);
  // An invoice issued with a Pay now link (slice 109): that invoice's page —
  // the id the issue put in `params`, else the list.
  if (key === INVOICE_PAY_LINK_ISSUED_MAIL) {
    const invoiceId = uuidParam(params, "invoiceId");
    return new URL(invoiceId ? `/invoices/${invoiceId}` : "/invoices", appUrl);
  }
  // An export (slice 95): the exports page, behind the vault's door, says
  // who exported what and when — the mail itself names nothing.
  if (key === VAULT_EXPORTED_MAIL) return new URL("/vault/exports", appUrl);
  // The door's alarm (slice 99): the client's Contacts tab, where that
  // person's portal access is paused — the id came from the vault, never a
  // person, and is held to a uuid's shape.
  if (key === DOOR_ALARM_MEMBER_MAIL) {
    const clientId = uuidParam(params, "clientId");
    return new URL(clientId ? `/clients/${clientId}/contacts` : "/clients", appUrl);
  }
  // A contract (slice 112b2): its page. The id came from the contracts module,
  // never a person, and is held to a uuid's shape.
  if (key === "contract.signed" || key === "contract.declined") {
    const contractId = uuidParam(params, "contractId");
    return new URL(contractId ? `/contracts/${contractId}` : "/contracts", appUrl);
  }
  // A decline (slice 98): the Vault tab where the ask is listed — the
  // project's for a project's ask, else the client's. The fan-out chose
  // receivers who reach that anchor; the ids are held to their shapes.
  if (key === "credential.ask_declined") {
    // `PROJECT_KEY_RE`'s shape (src/projects/service.ts), restated: that
    // module reaches the database.
    const projectKey =
      typeof params?.["projectKey"] === "string" && /^[A-Z][A-Z0-9]{0,7}$/.test(params["projectKey"])
        ? params["projectKey"]
        : null;
    if (projectKey) return new URL(`/projects/${projectKey}/vault`, appUrl);
    const clientId = uuidParam(params, "clientId");
    return new URL(clientId ? `/clients/${clientId}/vault` : "/vault", appUrl);
  }
  // A sealed ask (slice 93): an answerer's mail opens the ask itself —
  // `credential:unseal`, which every answerer holds, reads it; the id came
  // from the vault, never a person, and is held to a uuid's shape.
  if ((Object.values(SEALED_MEMBER_MAIL) as string[]).includes(key)) {
    const requestId = uuidParam(params, "requestId");
    return new URL(requestId ? `/vault/requests/${requestId}` : "/vault", appUrl);
  }
  // The renewal reminders (slice 89). The job chose, per receiver, a page
  // that receiver may open (`linkOf`, src/modules/vault/reminders.ts) and
  // fanned out once per choice, with the choice as a closed token in
  // `link`: an asset's own line on the client's Assets tab (`client:view`)
  // or Renewals (`asset:view`, which every asset receiver holds); an
  // agreement's Agreements tab (direct assignment and `client:view`), or
  // Renewals, or the inbox. Logins open on `/vault` filtered to the client
  // — `credential:view`, which every login receiver holds, opens it — or to
  // our own when there is no client (C49). The ids came from the job,
  // never a person, and are still held to a uuid's shape before they reach
  // a path; anything unexpected falls back to a page with no id in it.
  if (key === "expiration.asset_due") {
    const clientId = uuidParam(params, "clientId");
    const assetId = uuidParam(params, "assetId");
    return new URL(
      params?.["link"] === "asset" && clientId && assetId ? `/clients/${clientId}/assets#asset-${assetId}` : "/expirations",
      appUrl,
    );
  }
  if (key === "expiration.agreement_ending") {
    const clientId = uuidParam(params, "clientId");
    if (params?.["link"] === "agreements" && clientId) return new URL(`/clients/${clientId}/agreements`, appUrl);
    return new URL(params?.["link"] === "renewals" ? "/expirations" : "/inbox", appUrl);
  }
  // A signed contract ending (slice 112c2): its own page — every receiver
  // passed that page's rule (`contract:view`, the client in direct scope).
  if (key === "expiration.contract_ending") {
    const contractId = uuidParam(params, "contractId");
    return new URL(contractId ? `/contracts/${contractId}` : "/contracts", appUrl);
  }
  if (key === "expiration.logins_expiring") {
    const clientId = uuidParam(params, "clientId");
    return new URL(clientId ? `/vault?client=${clientId}` : "/vault?client=agency", appUrl);
  }
  // A login a client handed over (slice 96): `/vault` filtered to that
  // client — `credential:view`, which every receiver holds, opens it. The id
  // came from the broker, never a person, and is held to a uuid's shape.
  if (key === "credential.submitted") {
    const clientId = uuidParam(params, "clientId");
    return new URL(clientId ? `/vault?client=${clientId}` : "/vault", appUrl);
  }
  // A progress update due (slice 102): the project's Updates tab, which
  // `project_update:view` opens — every receiver holds it, and nobody is
  // reminded while the work module is closed (`RECEIVER_CODES` and `plan`,
  // src/modules/work/update-reminders.ts).
  // The key came from the job, never a person, and is held to
  // `PROJECT_KEY_RE`'s shape (src/projects/service.ts reaches the database).
  if (key === "project_update.due") {
    const projectKey =
      typeof params?.["projectKey"] === "string" && /^[A-Z][A-Z0-9]{0,7}$/.test(params["projectKey"])
        ? params["projectKey"]
        : null;
    return new URL(projectKey ? `/projects/${projectKey}/updates` : "/inbox", appUrl);
  }
  const projectKey = typeof params?.["projectKey"] === "string" ? params["projectKey"] : null;
  const itemNumber = typeof params?.["itemNumber"] === "string" ? params["itemNumber"] : null;
  // A sign-off decision lands on the project's Timeline tab (a version)
  // or its Files tab (a deliverable); a deliverable shared with the
  // company itself has no project and takes the one home.
  if (key === "approval.decided") {
    if (projectKey) {
      return new URL(
        params?.["subject"] === "deliverable" ? `/projects/${projectKey}/files` : `/projects/${projectKey}/timeline`,
        appUrl,
      );
    }
    const clientId = typeof params?.["clientId"] === "string" ? params["clientId"] : null;
    if (clientId) return new URL(`/clients/${clientId}/files`, appUrl);
  }
  // Files a client sent without a word (slice 153): on a task, that task, as any
  // notice about one; else the Files tab of the project, or of the company.
  if (key === "file.client_sent" && !itemNumber) {
    if (projectKey) return new URL(`/projects/${projectKey}/files`, appUrl);
    const clientId = uuidParam(params, "clientId");
    if (clientId) return new URL(`/clients/${clientId}/files`, appUrl);
  }
  return projectKey && itemNumber
    ? new URL(`/projects/${projectKey}/backlog?item=${projectKey}-${itemNumber}`, appUrl)
    : new URL("/home", appUrl);
};

/**
 * What a mail was about, in its own subject's words: what Settings shows of a
 * mail that was given up (`src/notify/given-up.ts`). It names nothing, as no
 * subject does. A key this build does not know (a deploy taken back) is null.
 */
export function mailSubject(key: string, locale: string, agency: string): string | null {
  if (isClientTemplate(key)) return clientMailSubject(key, locale, agency);
  return isMemberTemplate(key) ? COPY[key][locale === "sv" ? "sv" : "en"].subject : null;
}

/**
 * `notificationIds` are the inbox rows the mail is about. The mail of ONE notification
 * opens that one (`./open-path.ts`), and `linkFor`'s page is where every other leads.
 */
export function renderEmail(
  key: MemberTemplateKey,
  locale: string,
  params: Readonly<Record<string, unknown>> | null,
  notificationIds: readonly string[] = [],
): { subject: string; text: string } {
  if (key === MEMBER_DIGEST_MAIL) {
    // Counts, never names (C68 (e)): the outbox puts `{ counts }` here from
    // the linked rows still unread at send.
    const digest = renderMemberDigest(locale, params?.["counts"], {
      inbox: new URL("/inbox", appUrl).toString(),
      settings: new URL("/settings/notifications", appUrl).toString(),
    });
    if (digest) return digest;
  }
  const lang = locale === "sv" ? "sv" : "en";
  const copy = key === "project_update.due" && params?.["late"] === "1" ? UPDATE_LATE_COPY[lang] : COPY[key][lang];
  const [only, more] = notificationIds;
  const page = linkFor(key, params);
  const link =
    isNotificationKind(key) && only !== undefined && more === undefined
      ? new URL(openNotificationPath(only, page), appUrl)
      : page;
  return { subject: copy.subject, text: `${copy.body}\n\n${link.toString()}` };
}

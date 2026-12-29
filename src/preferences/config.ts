import { entitlementsSchema, type Entitlements } from "@/entitlements/resolver";
import { LOCALES, type AppLocale } from "@/i18n/config";
import { normalized } from "@/lib/unicode";
import { webAddress } from "@/lib/web-address";

/**
 * Preference vocabulary + pure materialisation (no database import so
 * client components and unit tests can use it). The service half is
 * ./service.ts.
 */

export const WEEK_STARTS = ["MONDAY", "SUNDAY", "SATURDAY"] as const;
export const DURATION_STYLES = ["hm", "clock", "decimal"] as const;
export const CURRENCIES = ["SEK", "EUR", "USD", "GBP", "NOK", "DKK"] as const;

/**
 * Curated IANA zone list (UI.md §8): the ones an EU agency and its
 * US-facing colleagues need. Not exhaustive by design — a free-text
 * override is a later request; anything here is accepted by Intl.
 */
export const TIMEZONES = [
  "Europe/Stockholm",
  "Europe/Oslo",
  "Europe/Copenhagen",
  "Europe/Helsinki",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Paris",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Warsaw",
  "Europe/Dublin",
  "Europe/London",
  "Europe/Lisbon",
  "Europe/Athens",
  "Europe/Kyiv",
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Vancouver",
  "America/Sao_Paulo",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
] as const;

export type Timezone = (typeof TIMEZONES)[number];
export const isTimezone = (v: unknown): v is Timezone =>
  typeof v === "string" && (TIMEZONES as readonly string[]).includes(v);

/** Entitlement modules a tenant may switch off for itself (gate 3). */
export const TOGGLEABLE_MODULES = Object.keys(
  entitlementsSchema.parse({}).modules,
) as readonly ToggleableModule[];
export type ToggleableModule = keyof Entitlements["modules"];

/**
 * The parts with a switch on Settings → Workspace, in the menu's order. Every
 * part a workspace may switch off but the two nobody can use: `issues` was
 * absorbed by the tasks in 2026, `continuity_box` is not built. A switch for a
 * thing that is not there is a question nobody can answer (C120).
 */
export const SWITCHED_PARTS = [
  "work",
  "time",
  "documentation",
  "vault",
  "portal",
  "invoicing",
  "contracts",
  "reports",
] as const satisfies readonly ToggleableModule[];

export const moduleKey = (m: ToggleableModule): string => `module.${m}.enabled`;

/** The typed view every page reads; defaults are the DATA_MODEL defaults. */
export type TenantPreferences = {
  defaultLocale: AppLocale;
  timezone: Timezone;
  weekStart: (typeof WEEK_STARTS)[number];
  showIsoWeek: boolean;
  durationStyle: (typeof DURATION_STYLES)[number];
  currencyDefault: (typeof CURRENCIES)[number];
  /** Tenant's own toggle per module (absent row ⇒ true). */
  modules: Record<ToggleableModule, boolean>;
  time: TimePreferences;
  finance: FinancePreferences;
  vault: VaultPreferences;
  mail: MailPreferences;
  portal: PortalPreferences;
  reports: ReportPreferences;
  onboarding: OnboardingPreferences;
};

export const PREF_KEYS = {
  timezone: "ui.timezone",
  weekStart: "ui.weekStart",
  showIsoWeek: "ui.showIsoWeek",
  durationStyle: "ui.durationStyle",
  currencyDefault: "finance.currencyDefault",
} as const;

/** Time module (2T — PLAN.md Phase 2T "Preferences"; DATA_MODEL.md §6.15). */
export type TimePreferences = {
  /** Running entry auto-stops at this bound (hours); lazy + cron, deterministic. */
  autoStopHours: number;
  /** In-app nudge after this many hours running. */
  nudgeHours: number;
  /** D6 amendment 2026-08-20: allow + flag by default; blocking is the tenant opt-in. */
  allowOverlap: boolean;
  /** Project-level entries (no task) with a required note. */
  allowEntriesWithoutItem: boolean;
  /** D2 instant tasks: project-less, description-only, forced non-billable. */
  allowAdhocEntries: boolean;
  /** D1 shifts: clock-in/out + breaks. */
  shiftsEnabled: boolean;
  /** Open shift auto-stops at this bound (hours). */
  shiftAutoStopHours: number;
};
export const TIME_PREF_KEYS: Readonly<Record<keyof TimePreferences, string>> = {
  autoStopHours: "time.autoStopHours",
  nudgeHours: "time.nudgeHours",
  allowOverlap: "time.allowOverlap",
  allowEntriesWithoutItem: "time.allowEntriesWithoutItem",
  allowAdhocEntries: "time.allowAdhocEntries",
  shiftsEnabled: "time.shiftsEnabled",
  shiftAutoStopHours: "time.shiftAutoStopHours",
};
export const TIME_DEFAULTS: TimePreferences = {
  autoStopHours: 12,
  nudgeHours: 8,
  allowOverlap: true,
  allowEntriesWithoutItem: true,
  allowAdhocEntries: true,
  shiftsEnabled: true,
  shiftAutoStopHours: 14,
};
/** Hour bounds the preference form and the parser both enforce. */
export const TIME_HOURS_MIN = 1;
export const TIME_HOURS_MAX = 48;

export type FinancePreferences = {
  /** The optional encrypted internal-cost layer (CEO/finance ✦). */
  costRatesEnabled: boolean;
};
export const FINANCE_PREF_KEYS: Readonly<Record<keyof FinancePreferences, string>> = {
  costRatesEnabled: "finance.costRates.enabled",
};
export const FINANCE_DEFAULTS: FinancePreferences = { costRatesEnabled: false };

/**
 * Vault (Phase 3V — AUTHZ.md §5's preference table, plan §3.4). The other
 * two `vault.*` keys land with the slices that build their surfaces.
 */
export type VaultPreferences = {
  /** A Reveal, Copy or TOTP code needs a second factor this recent (minutes). */
  stepUpMinutes: number;
  /** Reveals + copies + codes one member may take per rolling hour. */
  revealBudgetPerHour: number;
  /** The longest a share link may live (hours; slice 90). The database caps it at 7 days whatever this says. */
  shareLinkMaxTtlHours: number;
  /** Share links on or off for the whole workspace (slice 90; CP4: on). */
  allowExternalShareLinks: boolean;
  /**
   * When share links were last switched OFF (slice 90, the security
   * review's medium): every link made before this moment is dead for good,
   * so switching links back on never revives one that was live when they
   * were stopped. Written only by the preference service, on the true →
   * false change, from the database's clock; never part of a patch.
   */
  shareLinksStoppedAt: Date | null;
  /**
   * Logins shown to clients on or off for the whole workspace (slice 91;
   * C52 (d): default OFF). Switching it ON is `settings:manage_modules` ✦;
   * switching it OFF un-marks every shown login for good (C59 (b)). The
   * database reads this key itself (`vault_portal_credentials_on()`, the
   * `portal_vault_switch` policy): a contact sees no login while it is
   * anything but `true`.
   */
  allowPortalCredentials: boolean;
  /**
   * How long a client's ask to open their SEALED logins waits for an answer
   * before the client may confirm it themselves (slice 93; founder decision
   * C52 (g): 7 days by default, then the 48-hour notice — "7 + 2"; an agency
   * may lengthen it, a Swedish summer closure being longer than nine days).
   * Frozen on each ask when it is made, so changing it never moves an ask
   * already waiting.
   */
  sealedWaitDays: number;
  /**
   * Clients may hand logins over through their portal (slice 96; founder
   * decision C64; PLAN Phase 3V: default ON). Off, the portal offers no
   * "Send us a login" and the broker refuses — a pause on intake, never a
   * disclosure control: what was sent stays in the vault, for the team only.
   * `settings:edit` both ways (AUTHZ.md §5: a behavioural key).
   */
  allowContactSubmission: boolean;
};
export const VAULT_PREF_KEYS: Readonly<Record<keyof VaultPreferences, string>> = {
  stepUpMinutes: "vault.stepUpMinutes",
  revealBudgetPerHour: "vault.revealBudgetPerHour",
  shareLinkMaxTtlHours: "vault.shareLinkMaxTtlHours",
  allowExternalShareLinks: "vault.allowExternalShareLinks",
  shareLinksStoppedAt: "vault.shareLinksStoppedAt",
  // Spelled out in migration 20261005120000 too (the policy's function).
  allowPortalCredentials: "vault.allowPortalCredentials",
  sealedWaitDays: "vault.sealedWaitDays",
  allowContactSubmission: "vault.allowContactSubmission",
};
export const VAULT_DEFAULTS: VaultPreferences = {
  stepUpMinutes: 10,
  revealBudgetPerHour: 30,
  shareLinkMaxTtlHours: 168,
  allowExternalShareLinks: true,
  shareLinksStoppedAt: null,
  allowPortalCredentials: false,
  sealedWaitDays: 7,
  allowContactSubmission: true,
};
/**
 * Bounds the parser enforces (a stored value outside them falls back to
 * the default). The step-up window can only TIGHTEN the ✦ window every
 * credential:reveal check already applies (`STEP_UP_WINDOW_MINUTES`, 15),
 * so a longer one would be a setting that silently did nothing; the
 * budget is capped so no tenant setting turns it off.
 */
export const VAULT_STEP_UP_MINUTES_RANGE = { min: 1, max: 15 } as const;
export const VAULT_REVEAL_BUDGET_RANGE = { min: 1, max: 100 } as const;
/** A sealed ask's wait (days): never shorter than C52 (g)'s seven, at most sixty — the database's CHECK says the same. */
export const VAULT_SEALED_WAIT_DAYS_RANGE = { min: 7, max: 60 } as const;
/**
 * THE SHARE-LINK SWITCH'S ADVISORY LOCK KEY (slice 90's fix-pass review).
 * Switching links OFF takes it EXCLUSIVELY and stamps
 * `shareLinksStoppedAt` after it; making a link takes it SHARED before it
 * reads the switch. So a link is either made before the switch-off begins
 * stamping (and is stopped by the stamp, which is later than its birth),
 * or waits for the switch-off to commit and is then refused — links are
 * off, or, if they were switched on again meanwhile, its transaction began
 * before the stamp (`createShareLink` checks) — never a link born while
 * the switch was going off that escapes the stamp. The exclusive wait has
 * no `lock_timeout`: switching is a rare owner act, and links being made
 * meanwhile wait out their own bounded attempts and answer VAULT_BUSY. One
 * key per tenant; the single-argument 64-bit space every
 * `pg_advisory_xact_lock(hashtext(…))` in the product shares
 * (`src/modules/vault/budget.ts` says why that is acceptable).
 */
export const shareSwitchLockKey = (tenantId: string): string => `vault_share_switch:${tenantId}`;

/**
 * THE CLIENT-LOGINS SWITCH'S ADVISORY LOCK KEY (slice 91), the share
 * switch's protocol for C59 (b): switching client logins OFF takes it
 * EXCLUSIVELY and then un-marks every shown login; showing a login takes it
 * SHARED before it reads the switch. So a login is shown wholly before a
 * switch-off begins (and is un-marked by it) or after it commits (and is
 * then refused, the switch being off) — never shown in between and left
 * behind for the next switch-on to reveal. Same key space and the same
 * no-`lock_timeout` stance on the exclusive side as `shareSwitchLockKey`.
 */
export const portalCredentialsSwitchLockKey = (tenantId: string): string => `vault_portal_switch:${tenantId}`;

/** A share link lives an hour at least and seven days at most (CP4; the table's CHECK says 7 days too). */
export const VAULT_SHARE_TTL_HOURS_RANGE = { min: 1, max: 168 } as const;

/**
 * Mail the workspace sends on its own initiative (Phase 5). The reply address
 * (`mail.replyTo`, slice 100) is deliberately NOT here: only its confirmation
 * writes it (DATA_MODEL §6.18 item 8).
 */
export type MailPreferences = {
  /**
   * Each person at a client with portal access gets a summary every Monday
   * morning (slice 101; founder decision C69 (d): ON by default — an agency
   * that does not want Fortleva emailing its clients switches it off).
   * `settings:edit` both ways (AUTHZ.md §5: a behavioural key). Off stops
   * every client's; each person may also stop their own, and nobody at the
   * agency can start a person's again (`src/notify/client-mail-choice.ts`).
   */
  clientSummary: boolean;
  /**
   * One mail about half an hour after the agency has answered somebody at a
   * client, asked them for something or put something in their portal (slice
   * 152; founder decision C119 (c): ON by default). Off stops every client's,
   * and each person may stop their own, as above.
   */
  clientNews: boolean;
};
export const MAIL_PREF_KEYS: Readonly<Record<keyof MailPreferences, string>> = {
  clientSummary: "mail.clientSummary",
  clientNews: "mail.clientNews",
};
export const MAIL_DEFAULTS: MailPreferences = { clientSummary: true, clientNews: true };

/** What a workspace shows its clients about itself besides its name (slice 151; founder decision C119 (a)). */
export type PortalPreferences = {
  /** The agency's own privacy page, linked from the foot of the portal; null while there is none. */
  privacyUrl: string | null;
};
export const PORTAL_PREF_KEYS: Readonly<Record<keyof PortalPreferences, string>> = {
  privacyUrl: "portal.privacyUrl",
};

const PRIVACY_URL_MAX = 500;
/**
 * The address of a privacy page, as it is linked for clients, or null for
 * anything else (`webAddress`). Read at the write and again at every read, so
 * that a value stored some other way is a link that is not drawn.
 */
export const privacyPageUrl = (raw: unknown): string | null => webAddress(raw, { max: PRIVACY_URL_MAX });

export const WORKSPACE_NAME_MAX = 60;
/** What is looked at in the first place: a form may send a megabyte. */
const WORKSPACE_NAME_WRITTEN_MAX = 200;
/**
 * The name a workspace goes by, or null when it is no name: clients read it at
 * the top of their portal, in its sentences and as the sender of every mail, so
 * it is one line of plain writing. No control or direction marks, which could
 * make a sender read as somebody else's, nor the start of a mail header's encoded
 * word. And nothing that is plainly an address; a bare "Booking.com" may stand,
 * since companies are called that, though a mailbox may make a link of it.
 */
export function workspaceNameOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > WORKSPACE_NAME_WRITTEN_MAX) return null;
  const name = normalized(raw, "NFC").replace(/\s+/g, " ").trim();
  if (name === "" || name.length > WORKSPACE_NAME_MAX) return null;
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}<>{}@]|:\/\/|=\?/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return null;
  // "Booking.com" is a company's name; "www.booking.com", "booking.com/pay" and "booking.com:8080" are addresses.
  if (/(?<![\p{L}\p{N}])www\.|\.\p{L}{2,}(?:[/?#]|:\d)/iu.test(name)) return null;
  return name;
}

export type ReportPreferences = {
  /**
   * On the 1st, Fortleva drafts the month that just ended for every client
   * with someone in the portal and something to show (Phase 7 slice 120;
   * founder decision C96 (b): ON by default — one workspace switch; a
   * per-client one can come later on top). `settings:edit` both ways (a
   * behavioural key). Off: the drafter considers nobody and records nothing.
   */
  draftMonthly: boolean;
};
export const REPORT_PREF_KEYS: Readonly<Record<keyof ReportPreferences, string>> = {
  draftMonthly: "reports.draftMonthly",
};
export const REPORT_DEFAULTS: ReportPreferences = { draftMonthly: true };

export type OnboardingPreferences = {
  /**
   * The getting-started list on Home (Phase 6 slice 121; founder decision
   * C97 (d)): shown to the members who hold `settings:edit` while a step is
   * still undone. ON by default — a workspace whose steps are all done never
   * sees it; "Hide" on the card turns it off for the whole workspace and
   * Settings → Workspace turns it on again. `settings:edit` both ways.
   */
  checklist: boolean;
};
export const ONBOARDING_PREF_KEYS: Readonly<Record<keyof OnboardingPreferences, string>> = {
  checklist: "onboarding.checklist",
};
export const ONBOARDING_DEFAULTS: OnboardingPreferences = { checklist: true };

const DEFAULTS: Omit<TenantPreferences, "modules" | "defaultLocale" | "time" | "finance" | "vault" | "mail" | "portal" | "reports" | "onboarding"> = {
  timezone: "Europe/Stockholm",
  weekStart: "MONDAY",
  showIsoWeek: true,
  durationStyle: "hm",
  currencyDefault: "SEK",
};

/**
 * The workspace's time zone from its stored `ui.timezone` value — the same
 * reading `materializePreferences` makes (an unknown or missing value is the
 * default), for a reader that has only that one row: the outbox drain, which
 * runs under the platform principal across tenants and must not read every
 * tenant's preferences to find one (slice 105's design review: a raw read fell
 * back to UTC while `notify.emit`, through `readPreferences`, got Stockholm).
 */
export const workspaceTimezoneOf = (stored: unknown): Timezone => (isTimezone(stored) ? stored : DEFAULTS.timezone);

/** Parse the stored TenantPreference rows into the typed view (unknown values fall back). */
export function materializePreferences(
  defaultLocale: string,
  rows: readonly { key: string; value: unknown }[],
): TenantPreferences {
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const pick = <T extends string>(key: string, allowed: readonly T[], dflt: T): T => {
    const v = map.get(key);
    return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : dflt;
  };
  const modules = Object.fromEntries(
    TOGGLEABLE_MODULES.map((m) => [m, map.get(moduleKey(m)) !== false]),
  ) as Record<ToggleableModule, boolean>;
  const iso = map.get(PREF_KEYS.showIsoWeek);
  const bool = (key: string, dflt: boolean): boolean => {
    const v = map.get(key);
    return typeof v === "boolean" ? v : dflt;
  };
  const intIn = (key: string, range: { min: number; max: number }, dflt: number): number => {
    const v = map.get(key);
    return typeof v === "number" && Number.isInteger(v) && v >= range.min && v <= range.max ? v : dflt;
  };
  /** An ISO instant, or null for anything else. */
  const instant = (key: string): Date | null => {
    const v = map.get(key);
    if (typeof v !== "string") return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const hours = (key: string, dflt: number): number => {
    const v = map.get(key);
    return typeof v === "number" && Number.isFinite(v) && v >= TIME_HOURS_MIN && v <= TIME_HOURS_MAX ? v : dflt;
  };
  return {
    defaultLocale: (LOCALES as readonly string[]).includes(defaultLocale)
      ? (defaultLocale as AppLocale)
      : "sv",
    timezone: pick(PREF_KEYS.timezone, TIMEZONES, DEFAULTS.timezone),
    weekStart: pick(PREF_KEYS.weekStart, WEEK_STARTS, DEFAULTS.weekStart),
    showIsoWeek: typeof iso === "boolean" ? iso : DEFAULTS.showIsoWeek,
    durationStyle: pick(PREF_KEYS.durationStyle, DURATION_STYLES, DEFAULTS.durationStyle),
    currencyDefault: pick(PREF_KEYS.currencyDefault, CURRENCIES, DEFAULTS.currencyDefault),
    modules,
    time: {
      autoStopHours: hours(TIME_PREF_KEYS.autoStopHours, TIME_DEFAULTS.autoStopHours),
      nudgeHours: hours(TIME_PREF_KEYS.nudgeHours, TIME_DEFAULTS.nudgeHours),
      allowOverlap: bool(TIME_PREF_KEYS.allowOverlap, TIME_DEFAULTS.allowOverlap),
      allowEntriesWithoutItem: bool(TIME_PREF_KEYS.allowEntriesWithoutItem, TIME_DEFAULTS.allowEntriesWithoutItem),
      allowAdhocEntries: bool(TIME_PREF_KEYS.allowAdhocEntries, TIME_DEFAULTS.allowAdhocEntries),
      shiftsEnabled: bool(TIME_PREF_KEYS.shiftsEnabled, TIME_DEFAULTS.shiftsEnabled),
      shiftAutoStopHours: hours(TIME_PREF_KEYS.shiftAutoStopHours, TIME_DEFAULTS.shiftAutoStopHours),
    },
    finance: { costRatesEnabled: bool(FINANCE_PREF_KEYS.costRatesEnabled, FINANCE_DEFAULTS.costRatesEnabled) },
    vault: {
      stepUpMinutes: intIn(VAULT_PREF_KEYS.stepUpMinutes, VAULT_STEP_UP_MINUTES_RANGE, VAULT_DEFAULTS.stepUpMinutes),
      revealBudgetPerHour: intIn(
        VAULT_PREF_KEYS.revealBudgetPerHour,
        VAULT_REVEAL_BUDGET_RANGE,
        VAULT_DEFAULTS.revealBudgetPerHour,
      ),
      shareLinkMaxTtlHours: intIn(
        VAULT_PREF_KEYS.shareLinkMaxTtlHours,
        VAULT_SHARE_TTL_HOURS_RANGE,
        VAULT_DEFAULTS.shareLinkMaxTtlHours,
      ),
      allowExternalShareLinks: bool(VAULT_PREF_KEYS.allowExternalShareLinks, VAULT_DEFAULTS.allowExternalShareLinks),
      shareLinksStoppedAt: instant(VAULT_PREF_KEYS.shareLinksStoppedAt),
      allowPortalCredentials: bool(VAULT_PREF_KEYS.allowPortalCredentials, VAULT_DEFAULTS.allowPortalCredentials),
      sealedWaitDays: intIn(VAULT_PREF_KEYS.sealedWaitDays, VAULT_SEALED_WAIT_DAYS_RANGE, VAULT_DEFAULTS.sealedWaitDays),
      allowContactSubmission: bool(VAULT_PREF_KEYS.allowContactSubmission, VAULT_DEFAULTS.allowContactSubmission),
    },
    mail: {
      clientSummary: bool(MAIL_PREF_KEYS.clientSummary, MAIL_DEFAULTS.clientSummary),
      clientNews: bool(MAIL_PREF_KEYS.clientNews, MAIL_DEFAULTS.clientNews),
    },
    portal: { privacyUrl: privacyPageUrl(map.get(PORTAL_PREF_KEYS.privacyUrl)) },
    reports: { draftMonthly: bool(REPORT_PREF_KEYS.draftMonthly, REPORT_DEFAULTS.draftMonthly) },
    onboarding: { checklist: bool(ONBOARDING_PREF_KEYS.checklist, ONBOARDING_DEFAULTS.checklist) },
  };
}

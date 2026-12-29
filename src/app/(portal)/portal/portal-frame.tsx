import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { KeptTextOwner } from "@/components/kept-text";
import { AgencyMark } from "@/components/semantic";
import { cn } from "@/lib/utils";
import type { PortalPrincipal } from "@/portal";
import { agencyFace } from "@/portal/agency";

import { contractsShown } from "./contracts-shown";
import { invoicesShown } from "./invoices-shown";
import { loginsShown } from "./logins-shown";
import { reportsShown } from "./reports-shown";
import { PortalSignOut } from "./sign-out";

/**
 * THE PORTAL'S CHROME, and UI.md §11 makes it a short list — "no ⌘K, no
 * keymap, no timer": whose portal it is, who is signed in with the way out
 * beside it, and the pages. A page a client cannot reach from another is a
 * page that does not exist for them.
 *
 * IT IS THE AGENCY'S PORTAL, AND SAYS SO *(slice 151; founder decision
 * C119 (a))*: its initials and its name at the top, and at the foot how to
 * reach it and its privacy policy, where it has given them. Fortleva is named
 * once, in small print. `src/portal/agency.ts` holds why this is a system
 * read and what keeps it a safe one.
 *
 * It is a component and not a `layout.tsx` because `/portal/login` lives
 * under the same path and must render for someone with NO session: a
 * layout calling `requirePortalContext()` would redirect the sign-in
 * page to itself.
 *
 * `data-portal-surface` (slice 5) marks the region the byte comparison
 * is drawn around — everything a contact sees, and nothing else. The
 * chrome is deliberately INSIDE it: the bar and the "signed in as" line
 * are part of what the client gets, so a View-as page that rendered a
 * different header would be a different page. The red View-as banner
 * sits outside it, being the one thing on that route no contact ever
 * sees. The attribute is `""` rather than a value because nothing reads
 * a value: `e2e/view-as.spec.ts` selects on the attribute's presence.
 *
 * WHICH ENTRY IS CURRENT IS A PROP, NEVER READ OFF THE URL. This frame
 * renders on the member plane too, at `/view-as/…`, where the pathname
 * differs from the contact's `/portal/…` — so `usePathname` would draw
 * two different navs for one page and break byte-identity. The page
 * knows which one it is (AGENTS.md: state a shared component must
 * reflect is a required prop, never a default). The links point at the
 * PORTAL plane on both planes, as every link inside the surface does;
 * on the member plane they sit under `inert` and go nowhere, which is
 * what look-don't-touch means. No prefetch, for the reason every portal
 * link gives: on the member plane a prefetch of a portal-gated route
 * carries a member cookie and is refused, on every render.
 */
export type PortalNav =
  | "home"
  | "files"
  | "reports"
  | "company"
  | "logins"
  | "invoices"
  | "contracts"
  | "guide"
  /** Not one of the pages at the top: a setting, linked at the foot (slice 152). */
  | "emails";

const HOME = { key: "home", href: "/portal" } as const;
const FILES = { key: "files", href: "/portal/files" } as const;
const COMPANY = { key: "company", href: "/portal/company" } as const;

/**
 * "Reports" (Phase 6 slice 115; C91 (b)) — after Files, drawn only when there
 * is something behind it for THIS contact: at least one report published to
 * their client that they may read (`./reports-shown`, every profile). Under
 * View-as it is drawn the same way, and its page renders there too, as the
 * Files page does (`/view-as/reports`).
 */
const REPORTS = { key: "reports", href: "/portal/reports" } as const;

/**
 * THE FOURTH ENTRY, "Logins" (Phase 3V slice 91; C52 (d), C59 (a)), is
 * drawn only when there is something behind it for THIS contact: the
 * capability (main contacts only, the vault and portal modules open) and at
 * least one login shown — a count under the contact's own principal, where
 * the database's gate and switch decide (`portalLoginsShown`, once per
 * request through `./logins-shown`). So the frame takes the PRINCIPAL and
 * asks. On the member plane View-as hands it the
 * synthesised principal of the contact being looked through, which answers
 * the same — the byte comparison holds — while the logins page itself
 * never renders there.
 */
const LOGINS = { key: "logins", href: "/portal/logins" } as const;

/**
 * "Invoices" (Phase 4 slice 109; C79 (b)) — drawn, like Logins, only when there
 * is something behind it for THIS contact: a main contact whose client has at
 * least one SENT invoice or credit note (`./invoices-shown`). Under View-as the
 * entry is drawn for the byte comparison; its page never renders there (View-as
 * is open to members who hold no `invoice:view`).
 */
const INVOICES = { key: "invoices", href: "/portal/invoices" } as const;

/**
 * "Contracts" (Phase 4 slice 112b2; C85) — drawn, like Invoices, only when there
 * is something behind it for THIS contact: a main contact whose client has at
 * least one SENT contract (`./contracts-shown`). Under View-as the entry is
 * drawn for the byte comparison; its page never renders there.
 */
const CONTRACTS = { key: "contracts", href: "/portal/contracts" } as const;

/** What is where, and how the usual things are done (slice 157): last, for everybody. */
const GUIDE = { key: "guide", href: "/portal/guide" } as const;

export type PortalPage = { readonly key: Exclude<PortalNav, "emails">; readonly href: string };

/**
 * THE PAGES THIS CONTACT HAS, in the menu's order; their guide lists the same.
 * In sequence, for each ask is its own contact transaction, and each is asked
 * once per request whoever asks (`cache`, in the four files above).
 */
export async function portalPages(principal: PortalPrincipal): Promise<readonly PortalPage[]> {
  return [
    HOME,
    FILES,
    ...((await reportsShown(principal)) ? [REPORTS] : []),
    COMPANY,
    ...((await invoicesShown(principal)) ? [INVOICES] : []),
    ...((await contractsShown(principal)) ? [CONTRACTS] : []),
    ...((await loginsShown(principal)) ? [LOGINS] : []),
    GUIDE,
  ];
}

const FOOT_LINK =
  "rounded-sm text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export async function PortalFrame({
  name,
  nav,
  principal,
  children,
}: {
  name: string;
  /** The page's own entry — required, so a page cannot forget to say. */
  nav: PortalNav;
  /** Whose portal this is — for the entries that depend on it ("Logins"). */
  principal: PortalPrincipal;
  children: React.ReactNode;
}) {
  const t = await getTranslations("portal");
  const agency = await agencyFace(principal.tenantId);
  const entries = await portalPages(principal);
  return (
    <div data-portal-surface="" className="flex min-h-svh flex-col bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex w-full max-w-(--content-default) flex-col gap-2 px-4 pt-3 md:px-6">
          {/* The line WRAPS for one thing only, a sign-out that did not go
              through; a long name gives way before that. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <AgencyMark name={agency.name} />
            {/* One above the other: either can be long, and on a phone neither
                may push the other away. Whose portal, and who is signed in to
                it, is what somebody with two of them looks for. */}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground" title={agency.name}>
                {agency.name}
              </p>
              <p className="truncate text-xs text-muted-foreground">{t("signedInAs", { name })}</p>
            </div>
            <PortalSignOut />
          </div>
          {/* No overflow scroller: the entries wrap on a phone, and a scroll
              region needs a name and a tab stop the craft audit would
              otherwise flag (`e2e/audit.ts`). */}
          <nav aria-label={t("nav.label")} data-slot="portal-nav" className="-mb-px flex flex-wrap gap-x-4">
            {entries.map((entry) => {
              const current = entry.key === nav;
              return (
                <Link
                  key={entry.key}
                  href={entry.href}
                  prefetch={false}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "border-b-2 px-0.5 pb-2 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    current
                      ? "border-primary font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`nav.${entry.key}`)}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main className="flex-1">
        <KeptTextOwner id={principal.contactId} person={null}>
          {children}
        </KeptTextOwner>
      </main>
      <footer aria-label={t("foot.label")} data-slot="portal-foot" className="border-t border-border">
        <div className="mx-auto flex w-full max-w-(--content-default) flex-col gap-x-6 gap-y-3 px-4 py-4 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center md:px-6">
          <p className="min-w-0 wrap-anywhere sm:mr-auto">
            {agency.contactEmail === null
              ? t("foot.reach")
              : t.rich("foot.write", {
                  email: agency.contactEmail,
                  mail: (chunks) => (
                    <a className={FOOT_LINK} href={`mailto:${encodeURIComponent(agency.contactEmail!).replace("%40", "@")}`}>
                      {chunks}
                    </a>
                  ),
                })}
          </p>
          <p>
            <Link className={FOOT_LINK} href="/portal/emails" prefetch={false} aria-current={nav === "emails" ? "page" : undefined}>
              {t("foot.emails")}
            </Link>
          </p>
          {agency.privacyUrl === null ? null : (
            <p>
              <a className={cn(FOOT_LINK, "hit")} href={agency.privacyUrl} target="_blank" rel="noopener noreferrer">
                {t("foot.privacy")}
              </a>
            </p>
          )}
          <p>{t("foot.by")}</p>
        </div>
      </footer>
    </div>
  );
}

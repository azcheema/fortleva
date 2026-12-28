import { GlobeIcon, ShieldIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { AgencyMark } from "@/components/semantic";
import { cn } from "@/lib/utils";
import type { AgencyFace } from "@/portal/agency";

/**
 * The unauthenticated surfaces — /login, /signup, /invite/[token],
 * /reset-password, /reset-password/[token], /confirm-email/[token],
 * /ops/login, /portal/login, /portal/invite/[token], the portal's two
 * password-reset screens, a shared login's page and the page that stops
 * a client's mails — are the product's first impression, so
 * they share one lockup instead of drifting apart. It lives beside
 * /login because that is the canonical entry point.
 *
 * Four of them — both invitations and both planes' new-password screens —
 * ask somebody who has just clicked a link in an email to choose a
 * password, and a fifth (/confirm-email/[token]) asks for the password they
 * already chose, which is why they must look like the rest: a page that asks
 * a stranger for a password has to be recognisably part of the product they
 * were mailed a link to. (This paragraph used to call the
 * portal invitation "the only one that takes a WRITE from somebody with no
 * session"; `/invite/[token]` has done that since Phase 1, and the reset
 * and confirmation screens do too.)
 *
 * DESIGN SPEC §7: a centred max-w-sm column on --background, no card,
 * a 32px wordmark lockup at the top, controls at lg height and exactly
 * ONE --primary element on the page (the submit button). The three
 * planes must never be confused with one another, so each carries its
 * own mark and the platform plane additionally carries an eyebrow.
 *
 * THE PORTAL'S PAGES CARRY THE AGENCY'S NAME, NOT OURS (slice 151; founder
 * decision C119 (a)). A client knows the agency that mailed them and has never
 * heard of Fortleva. Where the link they followed says whose portal it is, its
 * mark and name stand where the wordmark does; where nobody can know yet (the
 * sign-in form, which every agency's clients share, and every link that no
 * longer works) it says "Client portal". Fortleva is named once, in small
 * print at the bottom.
 */
export type AuthPlane = "member" | "platform" | "portal";

/** Whose portal it is, or null where this page cannot know. Required on the portal's pages, so that none forgets to say. */
export type AuthAgency = Pick<AgencyFace, "name" | "privacyUrl"> | null;

/** lg control geometry (40px) for the auth forms — DESIGN SPEC §4. */
export const AUTH_CONTROL = "h-10 md:text-base";

function Mark({ plane }: { plane: AuthPlane }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground"
    >
      {plane === "platform" ? (
        <ShieldIcon className="size-4.5" />
      ) : plane === "portal" ? (
        <GlobeIcon className="size-4.5" />
      ) : (
        // The letterform, drawn rather than set: one shape, currentColor,
        // no second asset and no <picture> across themes (§8.7).
        <svg viewBox="0 0 16 16" className="size-4.5 fill-current">
          <rect x="4" y="3" width="8" height="2.4" rx="1.2" />
          <rect x="4" y="3" width="2.4" height="10" rx="1.2" />
          <rect x="4" y="7.3" width="6" height="2.4" rx="1.2" />
        </svg>
      )}
    </span>
  );
}

export function AuthShell({
  plane = "member",
  agency = null,
  eyebrow,
  title,
  description,
  footer,
  children,
}: (
  | { plane?: Exclude<AuthPlane, "portal">; agency?: undefined }
  | { plane: "portal"; agency: AuthAgency }
) & {
  eyebrow?: React.ReactNode;
  /**
   * Optional, because a whole-page state brings its OWN h1 inside a
   * `<PageState chrome="bare">` card and a page may have exactly one.
   * When it is absent the lockup stands alone above the card.
   */
  title?: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const t = useTranslations();
  return (
    // The lockup holds ONE baseline across the whole flow. Centring it
    // vertically drifted the wordmark by ~180px between /signup, /login,
    // /invite and the unavailable state — the four pages this component
    // exists to make look like one product.
    <main
      data-plane={plane}
      className="flex min-h-svh flex-col items-center justify-start bg-background px-4 pt-24 pb-12 md:pt-32"
    >
      <div className="flex w-full max-w-sm flex-col gap-8">
        <div className="flex items-center gap-3">
          {agency === null ? <Mark plane={plane} /> : <AgencyMark name={agency.name} />}
          {/* An agency's name can be long, and takes the lines it needs. */}
          <span className="min-w-0 text-3xl font-semibold wrap-anywhere text-foreground">
            {agency?.name ?? (plane === "portal" ? t("auth.portal.name") : t("common.appName"))}
          </span>
        </div>

        <div className="flex flex-col gap-6">
          {eyebrow || title || description ? (
            <header className="flex flex-col gap-1.5">
              {eyebrow ? <p className="eyebrow text-muted-foreground">{eyebrow}</p> : null}
              {title ? (
                <h1 className="text-xl font-semibold text-balance text-foreground">{title}</h1>
              ) : null}
              {description ? (
                // `wrap-anywhere`: several of these descriptions carry the
                // visitor's own email address, which has no break
                // opportunity at "." or "@" and would otherwise push a
                // phone-width page sideways once it is long enough.
                <div className="text-sm wrap-anywhere text-muted-foreground">{description}</div>
              ) : null}
            </header>
          ) : null}
          {children}
        </div>

        {footer ? (
          <div className="border-t border-border pt-4 text-sm text-muted-foreground">{footer}</div>
        ) : null}

        {plane === "portal" ? (
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
            {agency?.privacyUrl ? (
              <a className={authLinkClass} href={agency.privacyUrl} target="_blank" rel="noopener noreferrer">
                {t("portal.foot.privacy")}
              </a>
            ) : null}
            <span>{t("portal.foot.by")}</span>
          </div>
        ) : null}
      </div>
    </main>
  );
}

/**
 * A secondary link on an auth page. Deliberately NOT --primary: the
 * page is allowed exactly one primary element, and that is the submit
 * button.
 */
export const authLinkClass = cn(
  "rounded-sm font-medium text-foreground underline underline-offset-4",
  "hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
);

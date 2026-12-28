# RUNBOOK.md — Operating and self-hosting Fortleva

> **Status:** skeleton, opened 2026-08-17 (Phase 2 close-out; owed since Phase 1b). Kept current every phase — this is the credibility artifact behind `CONTINUITY_BOX.md` §10.2 ("you could run this without me" must be checkable). Sections marked *(TODO)* are headings with a one-line intent until the phase that fills them lands. Product decisions live in the other docs; this file is only *how to run it*.

## 0. What you are running

One Next.js 16 app (App Router, `src/app`) serving three planes on two hosts (`ARCHITECTURE.md` ARC-11): tenant + portal on `APP_URL`, the platform console on `OPS_URL`. PostgreSQL 18 or newer (Neon today; the migrations use `uuidv7()`, which 17 has not), its clock at UTC, as Neon's is: times are written without a zone. S3-compatible object storage (Cloudflare R2, EU jurisdiction; any S3 works — the transport is `src/storage`), Better Auth for identity, next-intl for sv/en. No queue, no cache, no third daemon in v1. Jobs are plain functions under `src/jobs/` invoked by cron (Vercel Cron in production; `pnpm tsx` locally).

## 1. Environment variables

Each row says where its variable is read. **A name that is misspelled is a variable that is not set, and nobody says so:** Fortleva does not start without the ones it cannot do without, and goes on in silence without any other.

| Variable | Required | Read by | Purpose |
|---|---|---|---|
| `APP_URL` | prod | `src/config` | Canonical tenant/portal origin (`https://app.fortleva.se` — founder decision C98). All absolute URLs, cookies (`__Host-flv.<plane>`), Better Auth `baseURL`. |
| `OPS_URL` | prod | `src/config` | Platform-console origin. Falls back to `APP_URL` in dev. |
| `DATABASE_URL` | yes | `src/db/client.ts` | **Pooled** connection as `app_runtime` (RLS enforced, no BYPASSRLS). All tenant/portal work. |
| `PLATFORM_DATABASE_URL` | prod | `src/db/client.ts` | Pooled connection as `app_platform` (BYPASSRLS — every use audited via `withPlatform()`). Platform console + jobs. |
| `DIRECT_URL` | migrate | `prisma.config.ts` | **Unpooled owner** connection for `prisma migrate` and seed only. Never used at runtime. |
| `BETTER_AUTH_SECRET` | yes — **production fails closed without it** (`src/config`, 2026-10-01: `next build` stops, and a started server answers 500 to every page — `next start` does not crash, so check a page, not a static asset; Better Auth's `AUTH_SECRET` is NOT a substitute, because the two secrets below derive from this name) | Better Auth | Signs every cookie and emailed verification link, seeds the portal's own secret (`portalAuthSecret`) and the rate limiter's subject key (`rateLimitSubjectKey`), **and is the key every TOTP secret and backup code is encrypted under** — Better Auth encrypts `TwoFactor` itself; `FIELD_ENCRYPTION_KEY` never touches it *(corrected 2026-09-24, slice 58 — this row said only "session/cookie signing; rotating it signs everyone out")*. **Read §5 before changing it.** Never set `BETTER_AUTH_SECRETS` (§5). |
| `FIELD_ENCRYPTION_KEY`, `FIELD_ENCRYPTION_KEY_ID` | yes — **production fails closed without both, as with the secret above** (slice 147, `src/crypto/root-key-settings.ts`: also on a key that is not 32 bytes, a name with other characters than letters, digits, `-` and `_`, and a `_PREVIOUS` that cannot be read) | `src/crypto/root-keyring.ts` | Root key (base64, 32 bytes) + id that wraps every tenant DEK (`TenantKey.wrappedDek`). **Losing it loses every encrypted column.** *(It does NOT encrypt the TOTP secret, which this row used to claim — `BETTER_AUTH_SECRET` does.)* See §5. |
| `FIELD_ENCRYPTION_KEY_PREVIOUS` | rotation | `src/crypto/root-keyring.ts` | Previous root key during a rotation window (`<id>:<base64>`). |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | prod | `src/config` → `src/storage/r2.ts` | Object storage. All four present ⇒ R2 transport at `https://<account>.eu.r2.cloudflarestorage.com`; absent ⇒ local-disk dev transport (`.dev-storage/`, refuses production). Any S3 endpoint works with a one-line change to the endpoint builder in `src/config`. |
| `DEV_STORAGE_SECRET` | dev | `src/config` | HMAC secret for the dev transport's signed URLs (falls back to `BETTER_AUTH_SECRET`). |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | prod (recommended) | `src/config` → `src/ratelimit` | Sliding-window rate limits on sign-in (per IP, then — since 2026-10-01 — per credential from that IP and per credential from anywhere; SECURITY.md §4) / sign-up / invite-accept / step-up / the session-gated password checks, and the portal's per-contact buckets. **Absent** ⇒ **fail-open no-op**, logged once on first use (a warning in production). **Set but EMPTY** ⇒ the same no-op on a loopback origin (the e2e server) and, anywhere else in production, the same fail-closed refusal as a missing `BETTER_AUTH_SECRET` (a build that stops, a server that answers 500) — an empty value is what a forgotten Compose or CI variable writes. Every subject (IP, address, principal id) is sent as an HMAC under a key derived from `BETTER_AUTH_SECRET` — the database never holds one as written, and rotating the secret forgives every counter. **Production gets its own database, never the dev one, on PAY-AS-YOU-GO with a budget alert:** a capped free tier is a quota an attacker can spend (a sign-in costs up to three commands), after which every bucket fails open until the month turns. A request waits at most one second per question before it is let through (three on a sign-in). The test harnesses never use it — `vitest.db.config.ts`, `playwright.config.ts` and `e2e/fixtures/seed-cli.ts` strip it, as CI has none — so a server you start by hand for the e2e to REUSE must be given both as empty values. To prove a configured database works: `pnpm exec tsx scripts/ratelimit-smoke.ts` (a throwaway subject spent past the per-credential limit, the last attempt refused; only the digest in Redis; cleans up; prints no host). **A locked-out person** (four or more sources — IPv4 addresses or IPv6 /48s — guessing at their address inside one quarter-hour) is let back in by the attack stopping: refused attempts are not counted, so the lock lifts at the first quarter-hour boundary (:00, :15, :30, :45) after the last guess — deleting the key would not outrun an attack that is still running. A neighbour on the same source (their IPv6 /48, or their carrier's shared IPv4) can shut them out from THAT network only — on another network they are unaffected. Each retry while shut still spends the per-IP budget and their source's budget, so the advice is: wait for the next quarter-hour, then try once. With `TRUSTED_PROXY_HOPS` at 0 or a short chain, every caller is ONE subject: ten sign-in requests from anybody then close sign-in on that plane for everyone, and five guesses from anywhere shut any one account — get the hop count right. |
| `MAIL_FROM_NAME`, `MAIL_FROM_ADDRESS` | prod | `src/config` → `src/mailer` | Sender identity — `MAIL_FROM_ADDRESS` on the SES identity's domain (`no-reply@mailer.fortleva.se`), or SES refuses every send. |
| `AMAZON_SES_ACCESS_KEY_ID`, `AMAZON_SES_SECRET_ACCESS_KEY` | prod — **Production scope ONLY** | `src/config` → `src/mailer/amazon-ses.ts` | *(Phase 5 slice 103, C71.)* The sending IAM user's key pair (§9, step 8: `ses:SendEmail` and nothing else, and only as an address at our mail domain). **Both or neither** — production off loopback refuses to boot with one alone. Absent ⇒ production refuses every send, as before (`mailer: production requires a real transport`). **Only the DEPLOYMENT sends real mail to anyone with these — a production build whose `APP_URL` is not loopback AND whose environment sets `MAIL_SEND_TO_ANYONE=1`**; every other process — `pnpm dev` on any address, the dbtests, the e2e server — keeps the dev transport unless `MAIL_TRANSPORT=amazon-ses` AND `MAIL_DEV_RECIPIENTS` say otherwise. Never give them to a Preview deployment: previews run on a Neon branch of real data (§6). Our own names, never `AWS_*`. With SES on, `MAIL_FROM_ADDRESS` must be a real address on the identity's domain and `MAIL_FROM_NAME` plain ASCII (no accents, quotes, commas or brackets), or the boot refuses. |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | prod, and any environment that should offer phone notifications | `src/config` → `src/push` | *(Phase 5 slice 106, C74.)* Our VAPID pair (RFC 8292), base64url — `pnpm exec tsx scripts/generate-vapid-keys.ts` prints one. **A pair or neither, and a pair that belongs together** — anything else stops the boot. **ONE PAIR PER ENVIRONMENT, AND KEEP IT**: every browser that turns notifications on subscribes against the public key and from then on accepts only pushes signed with the private one, so replacing the pair quietly ends every device's notifications (each person turns them on again). A server sends only to devices registered under its own pair (`push_subscription.vapid_key`) — another environment's devices on a shared or copied database are invisible to its sends and never counted against (the housekeeping's member and session rules, the same everywhere, still apply to them). Neither set: Settings → Notifications says phone notifications are not available on this server. The private key is a secret like the others (§5). |
| `WEB_PUSH_SUBJECT` | optional | `src/config` | `mailto:` or `https:` — who a push service contacts about our pushes (RFC 8292). Default `mailto:<MAIL_FROM_ADDRESS>`. **Real sending refuses a placeholder** (`.invalid`, `.test`, `.example`, `localhost`) at boot — Apple refuses every signature that names one — so a deployment with a key pair needs a real `MAIL_FROM_ADDRESS` or this. |
| `PUSH_TRANSPORT` | harnesses only | `src/config` | `dev` writes each push to `.dev-outbox/push.jsonl` instead of sending it (the e2e harness decrypts it). Refused on a production build off loopback. Unset with a key pair: real pushes, to Apple, Google, Mozilla and Microsoft only (`pushEndpointUrl`). |
| `MAIL_SEND_TO_ANYONE` | prod — **Production scope ONLY** | `src/config` | `1` declares THIS process the deployment that may mail anyone. Never in a Preview, never on a developer machine: a production build off loopback without it keeps the dev transport, and its `send()` refuses every message loudly — a forgotten flag is an error, never a silent drop. |
| `AMAZON_SES_REGION` | no | `src/config` | Default `eu-central-1` (Frankfurt, beside the database). **Must be an EU region** — any other value stops the boot, in every mode (mail at rest stays in the EU, SECURITY.md §9.3). |
| `AMAZON_SES_CONFIGURATION_SET` | recommended | `src/config` → `src/mailer/amazon-ses.ts` | The configuration set every send names — the one whose event destination publishes Bounce and Complaint to the feedback topic (§9, step 7). Letters, digits, `-`, `_`. |
| `AMAZON_SES_FEEDBACK_TOPIC_ARN` | prod (recommended) | `src/config` → `/api/mail-feedback` | The SNS topic SES reports bounces and complaints to (§9, step 4), `arn:aws:sns:<the SES region>:<account>:<name>`. The webhook accepts a message only from THIS topic and fetches only from `sns.<region>.amazonaws.com`. Unset ⇒ the webhook answers 404 and nothing is ever blocked automatically. |
| `MAIL_TRANSPORT`, `MAIL_DEV_RECIPIENTS` | dev only | `src/config` | `MAIL_TRANSPORT=amazon-ses` makes a NON-deployment (your `pnpm dev`) send real mail through SES — and then ONLY to the comma-separated exact addresses in `MAIL_DEV_RECIPIENTS` (your own inbox); every other recipient is refused (`amazon-ses: RecipientNotAllowedHere`), because a dev server's outbox is the shared dev database's, fixtures' and workspaces' mail alike, and a run of bounces can get the whole SES account paused. The flag without the list stops the boot. Any other value of the flag means nothing. The harnesses strip both, and the credentials. Reserved domains (`.invalid`, `.test`, `.example`, `.localhost`, `example.com/.net/.org`) are refused in every mode. |
| `FORTNOX_TRANSPORT` | prod only once Fortnox has said yes (§10) | `src/config` | *(Phase 4 slice 114, C89.)* `live` — connect to Fortnox itself; `fake` — the file-backed fake (`.dev-fortnox/`), for the harnesses, **refused on a production build off loopback**; anything else, or unset — **off, the default everywhere**: the Fortnox card says the connection is not available and nothing is ever asked of Fortnox. Production stays off until Fortnox's written consent (Developer Agreement §5.2/§5.7, C89 (a)). |
| `FORTNOX_CLIENT_ID`, `FORTNOX_CLIENT_SECRET` | with `live` — **the PRODUCTION app's: Production scope ONLY** | `src/config` → `src/integrations/fortnox/live.ts` | The Fortnox integration's own id and secret (§10). `live` without both stops the boot. **The secret is a root credential for every connected company** (with a company's TenantId it is a token for its books — the design review's S1): the production app's secret lives ONLY in production's environment — never in `.env.local`, a Preview or GitHub Actions; a developer uses the separate TEST app against Fortnox's sandbox companies. Each connection records the client id that made it, and a server never sends for another's. |
| `CRUX_TRANSPORT` | prod, at the website speed charts' release | `src/config` | *(Phase 6 slice 118, C94.)* `live` — Google's Chrome UX Report; `fake` — the deterministic fake, for the harnesses, **refused on a production build off loopback**; anything else, or unset — **off, the default everywhere**: no site is ever measured and the project's Website speed card says the server has it switched off. |
| `CRUX_API_KEY` | with `live` | `src/config` → `src/integrations/crux/live.ts` | The founder's Google API key (Google Cloud project "Fortleva", the Chrome UX Report API enabled, the key restricted to that one API, and to no address: Vercel's outgoing addresses change, and a key tied to one stops working). Free, but a quota (150 queries a minute per Google project) anyone holding it could spend: production's only in production's environment, never in `.env.local`, a Preview or GitHub Actions. `live` without it stops the boot. Sent as a request header, never in a URL; never logged. |
| `CRON_SECRET` | prod | `src/jobs/cron-auth.ts` | *(Slice 122, founder decision C98.)* The secret Vercel Cron sends as `Authorization: Bearer <CRON_SECRET>` on its GET calls to `/api/jobs/outbox` (every five minutes) and `/api/jobs/run` (hourly) — `vercel.json`. Vercel sends the project's value itself. **Unset ⇒ neither GET exists, in any environment** (404): no mail leaves the outbox and no job runs except by a manual POST. Random, 32+ characters (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`). Production scope only. |
| `JOBS_RUN_TOKEN` | recommended | `src/app/api/jobs/run/route.ts` | The MANUAL kick: a `POST /api/jobs/run` with header `x-jobs-token: <value>` runs every job once (in a window begun as §11's rule says, or the token stays behind in a file: `curl.exe -X POST -H "x-jobs-token: …" https://app.fortleva.se/api/jobs/run` — `curl.exe`, because in Windows PowerShell plain `curl` is `Invoke-WebRequest`). Unset ⇒ the POST exists only outside production. **The run deletes and sends across every workspace on that database** (AGENTS.md's paragraph on the route). |
| `TRUSTED_PROXY_HOPS` | no | `src/lib/client-ip.ts` | How many proxies in front of the app append to `x-forwarded-for`; the client is counted from the RIGHT by this many. **Default `1` is right on Vercel** (its edge sets the header). Raise it only for a CDN in front of Vercel. At `0` every caller is one subject and the sign-in rate limit closes sign-in for everyone (`src/config`). |
| `FX_TRANSPORT` | harnesses only | `src/config` | `fixed` = a made-up exchange-rate table for the test harnesses; **refused on a production build off loopback**. Unset ⇒ the ECB's daily file (non-SEK invoices). |
| `NODE_ENV` | — | everywhere | `production` turns on the production-only refusals (local transport, dev routes). |

Local dev: copy the values into `.env.local` (git-ignored). `prisma.config.ts` loads `.env.local` then `.env` for the CLI; Next loads them itself at runtime.

## 2. Database: roles, migrations, RLS

- **Three roles** (`TENANCY.md` §6.1): the owner (migrations only), `app_runtime` (RLS enforced; the app), `app_platform` (BYPASSRLS; console + jobs). Migration `20260808191500_security_foundations` creates the roles and policies; grants are re-asserted by every later migration that adds a table. It gives the two no password, and so no way in: `scripts/set-role-passwords.ts` does that and shows their two addresses, once (§11 step 9).
- **Migrate:** `pnpm prisma migrate deploy` (uses `DIRECT_URL`). Never `migrate reset` / `db push` against a database with data. Every migration is hand-reviewed SQL under `prisma/migrations/`; RLS policies, triggers and role grants live there, not in the schema file.
- **Seed:** `pnpm exec prisma db seed` runs `prisma/seed.ts` as the owner (`DIRECT_URL`). It writes the list of permission codes (`src/authz/catalog.ts`; how many there are, and at which `TEMPLATE_VERSION`, stands there and is pinned by `catalog.test.ts`, not here), and gives the new ones to the roles existing workspaces have (`runTemplatePropagation`). It can be run again at any time. **It is part of every release that raises `TEMPLATE_VERSION`** (§12, step 3), not a step of the setup alone: a role holds a new code only once the seed has run, so until then whatever the code guards is refused to everybody. That can be a safety control: in Phase 3 the switch that stops showing a client our data moved to a new code, and nobody could have turned it before the seed. CI runs it by itself, so no test notices a release that did not. It makes no workspace and no account: a deployment's first two accounts and its workspace come from `scripts/first-accounts.ts` (§11 step 9), which refuses a database already in use; the development database's came from `scripts/seed-naxdor.ts`, which works on that one only.
  - With `TENANT_KEY_BACKFILL=1` it also gives a key to every workspace that has none. A database that begins now never needs that: a workspace's key is made with its first secret. It makes none unless the window's `FIELD_ENCRYPTION_KEY` opens the newest workspace keys already there, and one of them is locked under the window's `FIELD_ENCRYPTION_KEY_ID`. Never set it in CI or in `neon-smoke.yml`.
- **After a migration, on the development database:** `pnpm test:db` (runs as the real `app_runtime` role; a superuser false-passes RLS). **Never on production:** it makes workspaces up, deletes them, and sweeps up after older runs. So the tests refuse to start in a window that names a database which is not on this computer *(slice 149)*. The registry posture test (`src/db/isolation.dbtest.ts`) fails if a tenant table lacks its policies; `src/db/model-registry.test.ts` fails if a model is unclassified; `src/export/manifest.test.ts` fails if a tenant model is missing from the export census.
- **Neon specifics:** the pooler is PgBouncer in transaction mode — GUCs are set with `set_config(..., true)` (transaction-local) by `withTenant()`; do not add session-level `SET`s. A running copy of the program keeps at most twenty connections for each of its two roles and closes one after five seconds without work (`src/db/pool.ts` says why). Whoever answers for an address on another computer has to prove to be that host, to the app and to the migrations alike, unless the address says `sslmode=disable` (`src/db/proven-host.ts`). Branching is fine for previews; production is the root branch of a project of its own (§11 step 8). Going back in time: §4.
- **To another PostgreSQL** (`CONTINUITY_BOX.md` §10.2): `scripts/make-backup.ts` out of the one, `scripts/restore-backup.ts` into the other, which has to be empty (§4, case B). It makes the two roles, sets the clock to UTC, and holds the result against what was copied, row counts and rules.

## 3. Storage: buckets, keys, migration to any S3

- Two buckets are planned: general (documents, exports) and continuity (sealed boxes, bucket lock; Phase 8). Keys are opaque `<tenantId>/<fileObjectId>`; the DB row (`FileObject`) is the source of truth for existence, size, sha256, kind.
- Uploads never pass through the app (presigned PUT with signed `Content-Length` + `Content-Type`, HEAD-verified on commit). Downloads are presigned GETs with `Content-Disposition: attachment`, off-origin. Server-produced blobs (tenant export zips) are written with `putObject()`.
- **R2 → any S3:** point the endpoint builder in `src/config` and the four `R2_*` variables at the new storage, then `scripts/restore-backup.ts --only files` puts every file there (§4, case C); or copy them key for key with `rclone copy`, never `rclone sync`, which also DELETES at the target what the source has not. No key rewrite is needed; `FileObject.r2Key` is endpoint-agnostic.
- Reconciliation: `src/jobs/expire-pending-uploads.ts` releases stale PENDING reservations — run by the hourly job (`/api/jobs/run`) since slice 122, for uploads presigned a day ago and never committed. *(Slice 146:)* its bytes, if any, are removed first, and the row becomes DELETED once they are gone, so what the storage refused is tried again the next hour; an upload that was refused at its end (no bytes yet, or not as many as announced) is left to this run too; and a document's cannot be finished later than 23 hours after it was begun, so the two never meet (`src/documents/upload-age.ts`). *(TODO: bucket↔DB orphan sweep once R2 env exists.)*

## 4. Backups and exports

*(Rewritten 2026-12-27, slice 148, C118. Until then this chapter said that there was to be a backup.)*

Three things stand between a mistake and a loss, each for another day:

| What | Reaches back | For |
|---|---|---|
| Neon's own history | 7 days, to the second | a mistake that is noticed soon |
| Neon's daily snapshot | 35 days | one that is noticed later |
| **A backup on a disk of your own, once a month** | as long as the disk lies there | the day the database, the storage or your account with one of them is gone |

The backup is also the only second copy of the files: Cloudflare keeps none of a file that was deleted there. The first two are switched on once (§11 step 8).

### Making a backup

**Once, before the first one:**

1. PostgreSQL's own programs: the installer for **version 18** from `https://www.postgresql.org/download/windows/`. Tick only **Command Line Tools**.
2. A USB disk with an empty folder on it, like `E:\Fortleva`. Everything of yours in it will be locked, so the disk itself needs no password.
3. A secure note in the password manager, `PRODUCTION backup`, with these lines and the values filled in, each between single quotes (the folder is the one §11's rule makes). When one of them is replaced one day (§5), replace it here too:

   ```powershell
   cd D:\fortleva-live
   Set-PSReadLineOption -HistorySaveStyle SaveNothing
   $env:DATABASE_URL = '…'
   $env:PLATFORM_DATABASE_URL = '…'
   $env:R2_ACCOUNT_ID = '…'
   $env:R2_ACCESS_KEY_ID = '…'
   $env:R2_SECRET_ACCESS_KEY = '…'
   $env:R2_BUCKET = 'fortleva-prod'
   pnpm exec tsx scripts/make-backup.ts --to E:\Fortleva
   ```

**Once a month:** plug in the disk and open **Windows PowerShell from the Start menu** (never the terminal inside VS Code: Claude can read that one). Paste the note's first two lines and press Enter, then the rest. The name it prints after `database:` must begin with the word on the recovery sheet's back. It asks for the **backup key**, copies what is new, and then opens and reads everything it has just made. Let it: a backup nobody has tried may be none. It changes nothing in Fortleva. When it says **"Tried: all of it opens, and is what was copied."**, close the window, unplug the disk, and put it where neither the computer is nor the paper with the keys: the disk and that paper together open everything.

**The first time**, press Enter where it asks for the key: it makes one and shows it once. Save it as `Fortleva backup key`, paste it back, and write it by hand beside the other two (§5). When all is done, unplug the disk, plug it in again, and run `pnpm exec tsx scripts/restore-backup.ts --from E:\Fortleva --check`: what was tried a moment ago may have come out of the computer's memory and not off the disk. The same on every new disk.

What else it may say:

- `NOT in the storage as it was uploaded: …`: the database names this file, and the storage does not have it, or has it with other contents (those are kept as well, with `.differs` behind the name). The rest is copied. Get a developer: something deleted or changed it there. Is it EVERY file, then `R2_BUCKET` names another storage: delete this backup, the folder with its date, set it right, and run it again.
- `WRONG: …` while it tries: the disk is bad, or the copy is. Take another disk.
- It broke off: run it again. What had arrived is not fetched a second time.
- There is no such folder: Windows has given the disk another letter this time. Change the letter in the last line, and never make a new folder for it.
- That is not the key of this folder: is it the right disk, and the right key? Then somebody has changed the folder. Make a new, empty one on another disk, and change the last line of the note.
- **A mail on a Monday names `backupOverdue`**: the last backup is 38 days old or more, or there is none yet. It comes every Monday until there is one.

**Was the disk in somebody else's hands?** Without the key nobody can read it, or change a backup without being found out. But run nothing that lies on it, the program neither. For the backups to come make a new, empty folder on another disk, and change the last line of the note.

**Once a year make a new, empty folder** beside the old one, without a space in its name (`E:\Fortleva-2028`). Change the last line of the note, and paste the same key where it asks for one. Delete the old folder when the new one holds three backups. What was deleted in Fortleva, a person's name too, lives on in old backups for as long as they do.

### Bringing a backup back

**First look in Fortleva itself.** A client or a project that has left its list is archived: **Show archived** above the list, open it, **Restore client** or **Restore project**. A deleted task lies for 30 days under its project's Backlog → **Deleted tasks** → **Bring back**. A deleted login or file has no such button, but it is not gone at once either: get a developer before you turn everything back.

**Then, which case is it?** Do no more than it needs: whatever was done after the moment you go back to is gone, in every workspace.

- **A. Something was deleted or changed by mistake, and everything runs.** Neon's own way back.
- **B. The database is gone**, or the account with it.
- **C. The files are gone**, or the account with them.

If A, first ask whether one thing can be typed in again by hand: on the page of step A2 Neon shows the database as it was, without changing it ("Query at timestamp", or "Preview data").

**Before the commands of A3 and B3** type `git status` in that window. It must say `nothing to commit`. If it does not, somebody has worked in `D:\fortleva-live`, and the first of the commands would put what they did into production for good: rename that folder, make it anew (§11, "A folder of its own for production"), and go on there.

**A. Back to an earlier moment, at Neon**

1. **Stop what runs by itself.** Vercel → the project → Settings → General → **Pause Project**; and Observability → Schedules → Cron Jobs → **Disable Cron Jobs**. Otherwise a mail that was waiting at that moment, a contract's perhaps, goes out a second time within five minutes.
2. Neon → `fortleva-prod` → its branch → Postgres database → Backup & Restore → **Restore from history** → a time just before the mistake (write it down) → Next → Restore. (With "Enhanced view" on, the date and time stand at the top of that page, and Restore beside them.) Longer ago than the history reaches: the snapshot of that day → Restore → One-step restore. Neon keeps today's state as a branch of its own, with `old` in its name. Leave it there: it knows what was done since.
3. A window prepared as §8 says, with the same two addresses, and beside them **`$env:DIRECT_URL = '…'`**, the same database's owner address. In this order:

   ```powershell
   pnpm exec prisma migrate deploy          # what the program has learned since that moment
   pnpm exec prisma db seed
   pnpm exec tsx scripts/check-keys.ts      # §5: the server's two keys open what came back
   pnpm exec tsx scripts/after-restore.ts   # below. Leave the window open until you have gone through its list
   ```

   If it cannot sign in: a snapshot that goes onto a protected branch gives all three roles a new password, the owner too. Take the owner's address anew from Connect (§11 step 8) into the window, then `pnpm exec tsx scripts/set-role-passwords.ts`, the two addresses it shows into the window as well, and the commands above once more, from the first. The owner's address goes into its entry `PRODUCTION DIRECT_URL`; the two into the notes `PRODUCTION settings` and `PRODUCTION backup`, and into Vercel.
4. Vercel → **Resume Project**. Then look at **Auto-assign Custom Production Domains** (§11 step 7): Vercel's papers have resuming switch it on, and it must be OFF. Were there new addresses? Redeploy, Promote.
5. **At once**, go through what `after-restore` has listed, from the top: until then a colleague you had taken out is back in. "What was done since", below, names nearly all of it.
6. The cron jobs on again, last. A month later, when nobody misses anything any more, delete the branch with `old` in its name: it is a whole copy, with the passwords of its day.

**B. Into a new database, from the disk**

1. Vercel, as in A1. Neon, or another provider with PostgreSQL 18: a new project with a new, empty database (§11 step 8). Is the storage gone too, a new bucket (§11 step 10).
2. A window as for a backup, but with **`$env:DIRECT_URL = '…'`**, the NEW database's owner address, instead of the two that end in `DATABASE_URL`, and the storage that is to have the files (the one you have, or the new one). Then

   `pnpm exec tsx scripts/restore-backup.ts --from E:\Fortleva`

   It takes the newest backup (`--backup "<date>"` for another one), asks for the backup key, and says what it found before it asks for a `yes`. The database comes back whole or not at all, is counted and compared with what was copied, table by table and rule by rule, and must say **"The database is back, and nothing is missing."** A file that the storage lacks, or has in another size, is put back; the others are left alone.
3. In the same window, in this order (the script lists it too):

   ```powershell
   pnpm exec prisma migrate deploy                # what the program has learned since that backup
   pnpm exec prisma db seed
   pnpm exec tsx scripts/set-role-passwords.ts    # shows the two new addresses: save them, as in §11 step 9
   $env:DATABASE_URL = '…'
   $env:PLATFORM_DATABASE_URL = '…'
   pnpm exec tsx scripts/check-keys.ts            # §5: the server's two keys open what came back
   pnpm exec tsx scripts/after-restore.ts         # below. Leave the window open until you have gone through its list
   ```

4. Vercel: the two new addresses, and the four `R2_` settings if the bucket is new. **Resume Project**, with a look at Auto-assign Custom Production Domains as in A4, Redeploy, Promote. The same values into the notes `PRODUCTION settings` and `PRODUCTION backup`, or the next backup copies the old database; the owner's address into its entry `PRODUCTION DIRECT_URL`, or the next release changes the old one; and the database's new word, `ep-…`, onto the recovery sheet.
5. **At once**, go through what `after-restore` has listed, from the top. Then the cron jobs on again, last.

**C. The files alone**

1. A new bucket with its CORS policy and token (§11 step 10). Is the bucket there, and only files in it are missing: leave out this step and step 3.
2. A window as for a backup, with that bucket's four settings: `pnpm exec tsx scripts/restore-backup.ts --from E:\Fortleva --only files`. It puts back what the bucket lacks, or has in another size, and leaves the rest alone.
3. Vercel: the four settings, Redeploy, Promote; and into the notes `PRODUCTION settings` and `PRODUCTION backup`.

A file uploaded after that backup is gone: Fortleva still shows its name, and opening it fails.

**What `after-restore` does**, once, before anybody is let in. It says what it found and asks for a `yes` (`--dry-run` only says it):

- It **pauses your clients' people**, everyone who could sign in. What was hidden from a client since then is marked as shown again, and a contract that was withdrawn could still be signed. Put a client's things right, then let its people in, one by one: the client → Contacts → **Resume access** (not for somebody you had paused since). The portal itself stays as it was, because a project's Portal tab and **End access** are there only while it is open. As long as nobody of a client is let in, the preview on that tab stays empty, and no monthly report is drafted for them.
- It signs everybody out, ends the links, codes and invitations that were waiting, and stops links to a login that nobody has opened: share those again.
- It holds back mail that had not gone out (Settings → Preferences lists it, with "Send again"), and takes the hour off progress updates that were waiting for theirs.

Then it lists what only a person can put right, in the order to do it: a colleague's password, phone or address that was changed because somebody had it is the old one again; whoever was taken out since then is back in, and whoever got fewer rights has the old ones; the settings are those of then, the bank details too, and so are the passwords in the Vault; what somebody asked you to delete is there again. Then client by client: what was hidden from them is shown again, an invoice that was paid or credited looks unpaid, and a contract that was signed waits for its signature again; and only after that their people. Last the money: what was invoiced or booked since looks as if nobody had. It refuses a database whose tables are older or newer than the program, and says which it is. **Is the window with its list closed too early**, the same line with `--dry-run` behind it shows the list again and changes nothing. Without that it would also end what people have begun since, so it says first when it was run before.

**What was done since.** After A, the state you left behind is still there, and in it Fortleva's own log. Neon → `fortleva-prod` → SQL Editor, on the branch **with `old` in its name**, with the moment you went back to in place of the one in here (`after-restore` names the last thing that was done before it, which does as well):

```sql
WITH named AS (
  SELECT id, name FROM client UNION ALL SELECT id, name FROM project UNION ALL SELECT id, name FROM contact
  UNION ALL SELECT id, name FROM document UNION ALL SELECT id, name FROM credential_item UNION ALL SELECT id, title FROM contract
  UNION ALL SELECT id, title FROM work_item UNION ALL SELECT id, title FROM project_update UNION ALL SELECT id, name FROM milestone
  UNION ALL SELECT id, name FROM service UNION ALL SELECT id, display_number FROM invoice UNION ALL SELECT id, title FROM time_report
  UNION ALL SELECT id, version FROM project_version UNION ALL SELECT id, name FROM role UNION ALL SELECT id, name FROM "user"
  UNION ALL SELECT m.id, u.name FROM member m JOIN "user" u ON u.id = m.user_id
)
SELECT to_char(e.created_at AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD HH24:MI') AS at,
       coalesce(who.name, lower(e.actor_type::text)) AS who, e.action, coalesce(what.name, task.name) AS what, place.name AS place, e.metadata
  FROM audit_event e
  LEFT JOIN named who ON who.id = e.actor_id
  LEFT JOIN named what ON what.id = e.target_id
  LEFT JOIN named task ON task.id = e.metadata->>'workItemId'
  LEFT JOIN named place ON place.id = coalesce(e.metadata->>'projectId', e.metadata->>'clientId', e.metadata->>'memberId')
 WHERE e.created_at > '2027-01-31 09:05 Europe/Stockholm'
   AND e.action !~ '^file\.|^job\.|_job$|jobs_|login_|viewed|reveal|copied|totp_|download|reminded|reminder_sent|alert|pdf_'
 ORDER BY e.created_at;
```

It lists what was done after that moment, one line for each act: who (`system` is Fortleva itself), what (the word under `action`), to what, and where. What was only looked at is left out. So is a changed wording of a task or of one's own comment, which that log does not have: a remark you took out of one stands in it again, for the client too. After B there is no such list. Go through it in this order. Of two lines about the same person or the same thing, the later one counts.

1. **A colleague was shut out, or changed a password or a phone.** Do it again at once: `member.suspended`, `role_removed`, `permission.revoked`, `client_removed`, `project_removed`, `password_changed`, `email_changed`, `factor_replaced`, `mfa_enabled`, `two_factor_reset`, `backup_codes_reissued`. (Was it one of a client's people who changed the password? That is step 6. An invitation you took back, `invite_revoked`, is withdrawn already: only do not send it again.)
2. **Something was hidden from a client, or taken back.** Do it again before that client's people are let in or invited: `"to": "INTERNAL"`, `"visibility": "INTERNAL"` or `"shown": false` at the end of a line (`"from": "INTERNAL"` is the opposite); `portal_disabled`, `hours_sharing_changed`, `retracted`, `withdrawn`, `unpublished`, `archived`, `deleted`.
3. **Money:** `issued`, `sent`, `paid`, `payment_undone`, `credited`. "Invoice numbers", below, comes first.
4. **A client did something,** and has to be asked for it again: `signed`, `declined`, `approved`, `approval_decided`, `changes_requested`, `request_created`, `comment_created`, `task_completed`, `credential.submitted`. Whoever stopped the weekly summary or the mail of the same day (`summary_stopped`, `news_stopped`) can only do that again themselves, with the link in one, or in the portal under "Emails you get".
5. **A login was put in, or got another password:** `credential.created`, and `credential.updated` with `"secretChanged": true` or `"totpChanged": true` (the key its codes are made from) at the end of its line. The Vault has the old one again, or none: type it in.
6. **A client's people, last,** when that client's things from steps 2 and 3 are right, because some of this lets them in. For each client in this order:
   - `contact.access_revoked`: "End access" again. (With `"reason": "address_changed"` at the end of the line it is no end of access, but the new address below.)
   - `contact.suspended`: do not let them in.
   - `contact.updated` with `"portalProfile"` at the end: somebody became a Collaborator, who sees less.
   - `contact.updated` with `"email"` at the end: somebody got a new address. With the old one, whoever has that mailbox could come in. For somebody who is only invited, changing it sends the invitation at once.
   - `password_changed` by one of them, because somebody else had the old one: "End access", then "Invite to the portal".

**Invoice numbers.** If an invoice went to a client after that moment, its number would be given out a second time. Had no invoice a number yet at that moment: Settings → Invoicing, and begin with the number AFTER the last one a client has got. Otherwise, before the next one is issued, in Neon → `fortleva-prod` → SQL Editor, on the branch the app runs on (not the one with `old` in its name), with the workspace's name, and that number in place of both `1049`:

```sql
BEGIN;
ALTER TABLE invoice_series DISABLE TRIGGER invoice_series_guard;
UPDATE invoice_series SET next_number = 1049, updated_at = now()
 WHERE tenant_id = (SELECT id FROM tenant WHERE name = 'Naxdor') AND next_number < 1049
RETURNING next_number;
ALTER TABLE invoice_series ENABLE TRIGGER invoice_series_guard;
COMMIT;
```

It must answer with one row that says `1049`. The invoices in between are no longer in Fortleva: put the copies your clients have with your bookkeeping, and look out for their payment yourself. An older invoice that was credited in between looks unpaid again, and asks your client for the money: credit it no second time, and get a developer. Until then let in and invite nobody of that client, and change no address there either: to somebody who is only invited, that would send the invitation.

**Fortnox**, where it is connected: what was booked there since then would be booked a second time, by the first hourly run. So before the cron jobs are on again: Settings → Invoicing → Fortnox → **Disconnect** (that page is there while Invoicing is on in Settings → Preferences). Then compare, in Fortleva under Invoices → Bookkeeping, where **Waiting for you** lists what was not sent. An entry that Fortnox has gets **Booked by hand…** (under ⋯). One that is said to be there perhaps, and is not, gets **Not in Fortnox…**. What is left after that Fortnox lacks: **Download them…**, and import that file there, once, because a connection made later never sends it. What is new goes the same way: **Make file**, until it says "Nothing new" (one file holds one financial year), and import such a file only if Fortnox has none of it; otherwise type in there what it lacks. Then connect it again. Had Fortnox only been connected after that moment, it is not connected now, and connecting it again would send all of that a second time: so **Make file** first, in the same way.

### Trying it for real

`pnpm exec tsx scripts/restore-backup.ts --from E:\Fortleva --check` opens and reads a whole backup, and needs nothing but PostgreSQL's programs and the backup key. **In the first weeks (§11 step 18), before the first client comes in, and then once a year, go the whole way back once, into a database nobody uses:**

1. Neon: a new project `fortleva-trial`, in Frankfurt, with Postgres 18. Nothing else of §11 step 8: do not protect it. Then its **Connect**, with the role `neondb_owner` and Connection pooling OFF.
2. A window as for a backup, but with `$env:DIRECT_URL = '…'`, the address Connect has just shown, and none of the other lines that begin with `$env:`. Then `pnpm exec tsx scripts/restore-backup.ts --from E:\Fortleva --only database`. **The name after `database:` must be the trial's, not the word on the recovery sheet.** It must say "The database is back, and nothing is missing."
3. The commands of case B, step 3, in the same window. The two addresses that `set-role-passwords` shows go into that window and nowhere else: not into Vercel, and not into the password manager, where they would take the place of production's. `check-keys` must say that both keys are right. What `after-restore` then lists is for the real day: read it once.
4. While you are there, the way of case A too: its step 2, in this project, to a few minutes ago. Then you know where it stands, and what Neon calls the state it puts aside. On that state, the branch with `old` in its name, run the statement of "What was done since" (above) with a day of last month in it: it must list what was done in Fortleva since that day. If it lists nothing, get a developer, because on the real day it is what you go by.
5. Close the window, delete the project `fortleva-trial` at Neon, and write the date on the recovery sheet's back.

### Exports

- **Tenant exports (the continuity commitment):** any member holding `tenant:export` (✦, step-up) generates a full export at `/settings/export`: one JSONL per tenant table, `manifest.json` (`schemaVersion`, per-model row counts + sha256, file pointers), file bytes bundled when ≤ 200 MB, stored as an `EXPORT` document — listed, downloaded and deleted ONLY on `/settings/export`, and only by a holder of `tenant:export` (the download and the delete step up; a delete audits `document.deleted`, and the zip's bytes stay in storage — nothing reclaims a deleted document's bytes yet). *(Slice 136b: until then it was "downloadable like any file" — listed in Files to every holder of `document:view`, employees included, and downloadable there.)* Encrypted bank fields and wrapped DEKs never leave. Audit: `export.requested` / `export.generated` / `export.downloaded`. Reading an export needs nothing from Fortleva: `unzip`, then one JSON object per line. *(TODO Phase 8: scheduled exports pushed to a tenant-owned bucket, `CONTINUITY_BOX.md` §10.1.)*

## 5. Key material

- **Root key** (`FIELD_ENCRYPTION_KEY`, id `FIELD_ENCRYPTION_KEY_ID`): wraps every per-tenant DEK (`TenantKey`). Stored in the deployment's secret store (Vercel env), in the founder's Bitwarden vault with Emergency Access configured (`CONTINUITY_BOX.md` §10.3) and once more on paper (next bullet), and nowhere else. **No key ⇒ no decryption of (among others — `SECURITY.md` §6.2 is the inventory, this is not) `Tenant.iban/bic/bankgiro/plusgiro` and (from Phase 3V) every vault credential.** *(`TwoFactor.secret` was listed here; it is Better Auth's, under `BETTER_AUTH_SECRET` — next bullet.)* Exports deliberately omit these columns for that reason.
- **Two copies of both keys, and a proof** *(slice 147, C118)*. `FIELD_ENCRYPTION_KEY` with its name (`FIELD_ENCRYPTION_KEY_ID`), and `BETTER_AUTH_SECRET` (below), can never be made again. They lie in the password manager, each as the PASSWORD of an entry of its own (of a password it keeps the earlier ones, should one be written over by mistake; of a note it keeps nothing), the encryption key's name as that entry's user name. And they lie once more on paper, away from the computer, and away from the backup disk: the disk and that paper together open everything. The paper copy is written BY HAND, never in a document and never through a printer: in groups of four, with a mark on the ones that look alike (0 and O; 1, l and I). The gaps between the groups are not part of it: they are never typed. A copy with one wrong character is found out on the day it is needed, so try both while the right one still exists: with production's two database addresses in the window (§8, "Before any of the scripts below"),

  `pnpm exec tsx scripts/check-keys.ts`

  asks for the key, its name and the secret, all three hidden, and tries them on every workspace's key and everybody's authenticator. Run it once for each copy: paste the one in the password manager, from those two entries, and type the one on paper. Never give it what Vercel shows: that one is right already. It changes nothing and prints none of them. What it answers:
  - **Both are right in this copy**: write the date on the recovery sheet, on the line of that copy, and try the other one.
  - **NOT proven**: nothing is locked with that one yet. Save a login in the vault, set up two-factor, and run it again. If it says that nothing is locked under that NAME, look first whether you typed the name as it stands.
  - **Locked with a key named …**: the encryption key was replaced once, and a part is locked with the other one. Run it again with your copy of that one.
  - **The key is right and its name is not**: correct the name in that copy, and run it again. If it adds that others are locked with another key which does go by that name, there are two keys and this copy has one of them: look for the other as under WRONG. The server is to be touched only if it says so and the app cannot open the logins in the vault either: then give it both, that copy's key and the right name, and press Redeploy and Promote.
  - **This one key goes by more than one name**: the same key was given a new name on the server once. Write both on the copy. The server needs the older one too (the one that does not stand in `FIELD_ENCRYPTION_KEY_ID`), or what was locked under it stays shut: `FIELD_ENCRYPTION_KEY_PREVIOUS` = `<older name>:<the key>`, then Redeploy and Promote. If it says to get a developer, change nothing there and do that.
  - **… of the authenticators are locked with another**: the sign-in secret was changed on the server once (below), and somebody's two-factor is still from before that. Is this copy the later of the two? Then it is right, and those people need their two-factor reset (§8). Otherwise find the later one.
  - **Two different keys go by the name …**: the encryption key was changed and its name was not. Keep this copy and change nothing on the server. The other one is your other copy, or an earlier password of its entry in the password manager; then get a developer.
  - **WRONG**: run it once more and type slowly. Wrong again: do not change that one on the server, which may then be the only one that has it. Try the other copy, and look at the earlier passwords of its entry in the password manager (Bitwarden: Password history). (A sign-in secret that has just been replaced on the server gets this answer too, until somebody has set up two-factor again: do that, §8, and run it again.)
  - **No copy is right**: open the variable in Vercel (Settings → Environment Variables). If it can still be shown there, save it again from there, in both places. If it is marked Secret (Sensitive, in older ones) it cannot be. On the first evening, with nothing but a trial login in the vault, start over with two new keys and a new, empty database: §11, step 3 (those two lines alone), then 4, 8, 9, 13 (the lines that are new), 14 and 15. The old project can be deleted when its protection is off (step 9 says how). Later, change nothing, and get a developer: for as long as the server runs with the right key, everything can be locked again with a new one.

  Once after the first sign-in (§11 step 15), and whenever a copy was touched.
- **The backup key** *(slice 148)*: `Fortleva backup key`, 77 characters from `AGE-SECRET-KEY-PQ-1` on. It opens every backup on the disk (§4) and proves that a backup is yours, and the server never has it. Keep it as you keep the other two: in the password manager, and by hand on paper. `make-backup` asks for it every time and tries the backup with it; once a year type it from the paper there. Lost: nothing but the old backups is shut. Make a new, empty folder, name it in the last line of the note (§4), and press Enter where the next backup asks for a key: it makes a new one. Known to somebody else: the same, and delete the old folder, because whoever gets the disk too reads everything on it.
- **What production refuses to start with** *(slice 147; `src/crypto/root-key-settings.ts`)*: an encryption key that is missing, not whole or without a name; and either of the two when somebody else could have it: the throwaway ones in this repository's own workflows, a key that is not random, a `BETTER_AUTH_SECRET` under 32 characters or the same few over and over, a space, a quotation mark or a line break anywhere in them. The build stops and says which.
- **Rotation, a new encryption key: not possible yet.** The job that would lock every workspace's key again, with the new one, is not built (`SECURITY.md` §6.1). Until it is, what the old key locked needs the old key for good, so a key that somebody else may have is answered where the logins are used, by changing them there (§8). `FIELD_ENCRYPTION_KEY_PREVIOUS` is for that day, and for a key that was once given another name (above).
- **Better Auth secret (`BETTER_AUTH_SECRET`)** *(rewritten 2026-09-24, slice 58 — this line said "rotating signs everyone out; no data loss", which is false)*. Better Auth encrypts every TOTP secret and backup code under it, so it is key material, not just a signing secret.
  - **Do not replace it as routine hygiene.** After a swap no factor decrypts: every member with 2FA is locked out, and so is the console's sole operator, whose factor is the only way in (then `scripts/reset-two-factor.ts`, §8, for each; and set yours up again before the saved copies are tried, or the new one opens nothing). To sign everyone out, delete sessions instead (§8).
  - **Never set `BETTER_AUTH_SECRETS`**, Better Auth's versioned list, as a gentler rotation. When it is set, its first entry REPLACES every instance's `secret` (`context/create-context.mjs`) — the portal's `portalAuthSecret` included, which silently puts the portal back on the shared secret that `src/config` explains it must not share — and the existing `TwoFactor` rows carry no version envelope, so they decrypt only through the old single value anyway. Nothing here has tested it.
  - **If it has LEAKED, replace it anyway: the factors are lost either way.** Whoever holds it can sign an email-verification link for any address — which on the member plane, since C30, confirms an unverified account only together with that account's PASSWORD (the confirmation page checks both; before C30 the link alone confirmed it and signed the person in), so in practice it confirms addresses the holder signed up themselves, without their mailboxes; with a database read as well, it forges the cookie of every live session (`session.token` is stored plain; the cookie is that token and an HMAC under this secret), the console's factor-stamped sessions included, and decrypts every seed. So, in order: (1) set a new value, in both saved copies and the note `PRODUCTION settings` too, then Redeploy, Promote, and set the Skew Protection Threshold on that deployment (§12, steps 4 and 5): until then the leaked one goes on serving. The portal's derived secret changes with it, ending every portal session; (2) as `app_runtime` (see §8), reset every factor: `DELETE FROM two_factor; UPDATE "user" SET two_factor_enabled = false;` — both statements, `SECURITY.md` §3.5 says why the second is not optional; (3) sign everyone out, trusted devices included (§8); (4) remove any account the holder may have made — nothing records when an address was CONFIRMED (`"user".updated_at` is only a proxy for it) and `app_runtime` cannot see memberships, so list every user created or updated during the exposure (`SELECT email, created_at, updated_at FROM "user" WHERE updated_at >= $1;`) and, for each one nobody can vouch for, run §8's statement for **an account somebody else signed up** (the one with no `email_verified` filter: the holder can confirm their own sign-ups, so the other statement would miss them). The membership foreign key refuses it for anybody already in a workspace, which is the membership check; those are founder decisions; (5) members re-enrol at `/account`, and every sign-up link still in somebody's inbox is dead — those people sign in with their password and are mailed a fresh one (C30; three an hour); and the operator re-enrols through `/ops/login`'s ramp **at once**, because until then the console opens with the password alone (`SECURITY.md` §3.5, the bounded window).
  - **Custody: like the root key, and tried with it** (above). Lose it with no copy and the effect is the leaked case's step (2) without the choice.
- **The other keys, when one has to be replaced.** R2 and Amazon: make a new one there, put it into Vercel and into the password manager (the note `PRODUCTION settings`, and `PRODUCTION backup` where it has that line), Redeploy and Promote, and then delete the old one there. Upstash: reset the token there, then the same. **Neon: a new password for the role that is there (§8, the theft's step 4), never a new role, and never delete one.** A role made in Neon's Console passes by the walls between the workspaces (`TENANCY.md` §6.1), and nothing would say so. The app stands still until the new address is in Vercel and promoted. The runtime R2 credential must never gain delete rights on the continuity bucket (INV-10).

## 6. Deploy

- **Vercel (Pro):** `pnpm exec prisma generate && pnpm build` (`vercel.json`'s `buildCommand` — the generated database client is not in git), Node 22 (`package.json` `engines`), region **`fra1`** (Frankfurt, beside the database) — pinned in `vercel.json` (`regions`), so it is asserted rather than left to the project default (`iad1`). Env per §1. **Cron (slice 122, `vercel.json`):** `/api/jobs/outbox` every five minutes (mail and the phone-notification backstop) and `/api/jobs/run` at minute 7 of every hour (every job), both GET with `CRON_SECRET`; Vercel → Observability → Schedules → Cron Jobs shows each call and its status code, and a job that fails logs one line naming itself (no data). Node 22 is what CI tests on; change both together. Crons run on Production deployments only, never on Previews. Going live step by step: §11. Preview deployments use a Neon branch and the local/dev-safe values; never production keys.
- **Self-host:** any Node 22 host: `pnpm install --frozen-lockfile && pnpm exec prisma generate && pnpm build && pnpm start` behind a TLS-terminating proxy that forwards `Host` and `x-forwarded-for` (rate limits and audit rows use it). Two hostnames. **Amended 2026-09-10: the platform console REQUIRES a distinct `OPS_URL`.** With it unset, `planeForHost` never answers "platform", and `src/proxy.ts` now 404s `/ops/login` and `/api/platform-auth/*` along with `/ops` — so the console, its MFA gate, the factor guard and the enrolment ramp are all absent in single-host mode. That is deliberate and fail-closed (decision 9 puts the console on its own host; serving its credential form on the tenant origin was a second front door with no console behind it), but it means single-host is now a MEMBER-PLANE-ONLY configuration. Set `OPS_URL` to a distinct hostname to work on the console. See `ARCHITECTURE.md` ARC-11 and `SECURITY.md` §3.5.
- **Pre-flight checks (CI runs the same):** `pnpm typecheck` · `pnpm lint --max-warnings 0` · `pnpm test` · `pnpm test:db` (against a real Postgres as `app_runtime`) · `pnpm build` · `pnpm test:e2e` (§7).
- **Smoke after deploy:** sign in → `/home` renders in the member's locale/time zone → upload a file → generate an export and open the zip.

## 7. Browser tests (the e2e harness)

Added 2026-08-17. The unit and DB suites cannot see a control that lies about the database or a theme re-applied on mount — both were real founder-reported bugs. This suite runs the real app in a real browser and exists to catch that class.

- **Run:** `pnpm test:e2e` (headless, list reporter + HTML report) or `pnpm test:e2e:ui`. First run needs the browser once: `pnpm exec playwright install chromium` (~700 MB on disk; chromium + headless shell only — no other engine, and on Linux add `--with-deps` for the OS packages).
- **The server is not yours to start.** `playwright.config.ts` runs `pnpm build && pnpm start` itself on `http://127.0.0.1:3000` with `APP_URL` pinned to that origin — Better Auth pins `baseURL`/`trustedOrigins` to `APP_URL` (INV-D2), so a foreign origin makes every sign-in POST fail as cross-origin. It is a production build on purpose: `next dev` double-mounts under Strict Mode and would mask exactly the mount-time bugs this suite hunts. Locally an already-running server on that port is reused; in CI it never is. Env comes from `.env.local` / `.env` (§1) — the same secrets the app and `pnpm test:db` need.
- **What it covers** (one worker, serialised, ~6 min cold): `e2e/theme.spec.ts` (the light/dark preference survives navigation, reload and every later mount of the toggle, with the OS scheme emulated both ways), `e2e/visibility.spec.ts` (a document's visibility control agrees with the stored row in both directions, on `/files` and on the client Files tab, and a failed change says so instead of looking like a silent revert), and `e2e/visual.spec.ts` (§ `UI.md` 10.14 — 48 stops × light/dark × desktop/mobile = 192 screenshots to `.design-shots/` (written locally only — CI skips the file write, nothing there reads them), plus a per-stop DOM audit: one `h1`, no invisible text, no untranslated keys, no horizontal overflow at 390 px, no console errors or failed requests).
- **Fixtures — the data-safety contract** (`e2e/fixtures/tenant.ts`, `e2e/fixtures/seed-cli.ts`): `global-setup` provisions a throwaway tenant with slug `e2e-<random>` through the ordinary `provisionTenant()`, an owner at `@test.invalid` whose password is generated per run and passed to the fixture process in an env var (never written to a file, never printed), and a workspace to photograph — clients (one archived, one long-named), projects across three statuses, contacts, services, milestones, documents at every visibility, a pending invitation. Sign-in goes through the real login form; the resulting session is stored in `.auth/` (git-ignored). **No tenant the fixture did not create is ever read or written — `naxdor` least of all.** *(True of the FIXTURE, and it always was. It was never true of the CI **job**, which ran `prisma/seed.ts` first — and that upserts the permission catalog and then calls `runTemplatePropagation`, which enumerates **every tenant in the target database** and opens a write transaction per tenant. Corrected 2026-09-01: the job's database is now a throwaway service container with no other tenant in it, so the fixture's promise and the job's behaviour finally agree. The one workflow still pointed at the shared dev database — `neon-smoke.yml` — is manual and says so in its own header.)* The DB work runs under `tsx` in its own process because the generated Prisma client is ESM and Playwright transpiles tests to CJS.
- **Teardown guarantee:** `global-teardown` runs after the whole run — passed, failed or interrupted — and deletes the rows, the tenant, the owner, the audit trail, the stored bytes and the session state. It refuses outright to delete a tenant whose slug is not `e2e-`-prefixed, and every fixture write asserts the same prefix first. It is idempotent, so CI runs it a second time with `if: always()` after a cancellation. **Verify after a run:** `select slug from "Tenant" where slug like 'e2e-%'` must return nothing.
- **CI:** the `e2e` job in `.github/workflows/ci.yml` — runs after `isolation`, brings up its **own `postgres:18` service container**, migrates it from empty, seeds it, caches `~/.cache/ms-playwright`, installs chromium, runs the suite, force-cleans the fixture, and uploads `playwright-report/` **and `test-results/`** on failure **or cancellation** (a job killed by `timeout-minutes` is cancelled, not failed — and the HTML report is only built when a run ends, so `test-results/` is the part that survives a kill). It is **blocking**: if it starts flaking, add `continue-on-error: true` to that job rather than deleting it. *(Amended 2026-09-01. The `isolation-db` concurrency group is **gone** — it existed only because this job and the isolation suite shared one dev database. The ordering stays, and it is now a **cost** control rather than a data one: a red isolation run skips this job, so a failing push pays for one db job instead of two. **Amended 2026-09-09:** it is `needs: [isolation]`, singular — the `check` job was **merged into `isolation`** (typecheck, eslint and `pnpm test` are now its first three steps, before `migrate deploy`, each with its own `timeout-minutes`). Two jobs were paying checkout + install + `prisma generate` twice and GitHub rounds every job up to the whole minute separately, so 94 s + 138 s billed as 5 minutes for 232 s of work. Same commands, same order, same gating — one job. This job also now restores `.next/cache` before the suite, because next 16.3 writes a Turbopack build cache by default that CI had never read. Under CI the suite no longer writes the 192 `.design-shots/` PNGs — nothing reads them there — while every DOM/craft/console assertion still runs.)*

## 8. Incident quick reference

*What stands here as SQL needs somebody who knows it, as the database role it names. What the founder is to do alone has a button or a script.*

- **A mail says "the hourly run needs a look"** *(slice 146)*. It comes to the accounts that may open the console, when a job has failed more than once within a day, or found something as often that needs you, and again every day for as long as it lasts. It names the job and why: an error's name, how many it could not do, that it was not done in five minutes, or that it was not started because the run had no time left (then an earlier job is what takes so long). Three of them are ours to put right. `storageFull: no room for the monthly reports of N workspace(s)`: nothing failed and the run is green, but those reports wait until there is room, and nobody in the workspace is told. The log names it (`report-drafts: tenant <id>: its storage is full`); its limit is `entitlements.limits.maxStorageBytes` on its row in `tenant` (none is set by default), and deleting files does not make room yet. `pushes: our signature is refused by <service>`: no phone of that service gets a notification (`web.push.apple.com` is every iPhone). Look at `WEB_PUSH_SUBJECT`, or `MAIL_FROM_ADDRESS` where that is not set: it must be an address that exists; then at the server's clock. **Do not make a new key pair for it**: every phone would be silent until its owner turned notifications on again. The report ends by itself, with the first push that service takes or three hours after the last one it refused. `websiteSpeed: Google refused the key`: `CRUX_API_KEY`. Vercel → Logs, in the quarter of an hour before the time the mail gives, has the line `jobs: <name>: <why>`, and above it, where it was one workspace's trouble, the job's own line with that workspace's id, or the id of the one thing it could not do. The other jobs of that hour ran: each is caught alone, and none is waited for longer than five minutes. That no mail comes does not prove that all is well, since mail may be what is broken: Vercel → Observability → Schedules → Cron Jobs shows how every run ended (200; 500 when a part of it failed; 504 when the whole run was cut off). `stuckMail` means that single mails have been tried for more than two hours; they go on being tried for three days, and what is given up after that stands under Settings → Preferences in its workspace, with "Send again".
- **`https://app.fortleva.se/api/health` answers 503** *(slice 146)*, or the service that asks it (§11, step 17) says so. `failing` is one word. **`database`**: one of the app's two roles gets no answer; Neon's own status page first, then whether a password was changed. **`jobs`**: the hourly run has not finished for three hours; Vercel → Observability → Schedules → Cron Jobs, whether it is called and what it answers (404 = `CRON_SECRET` is missing or was changed without a new deployment). **`mail`**: a mail of two hours ago has not gone out, nor has any other since it was written, or what was given up since the last mail that went says that none does; the SES console (paused, or still in its sandbox), and the `outbox:` lines in Vercel's log. On a quiet night it can be that one mail's own fault, and is over as soon as another goes. **Mail that goes out an hour late is none of these**: then only the five-minute call has stopped (`/api/jobs/outbox`, on the same page), and the hourly run sends what waits. No answer at all: the server is down; Vercel's status page, then the version you promoted last: go back to the one before it (§12, "To go back").
- **Switch a module off**: for one workspace, its owner does it under Settings → Preferences. For every workspace at once, or where no owner can, a `FeatureFlag` row (`module.<key>`, `tenantOverrides`), gate 1 in `src/entitlements/resolver.ts`; there is no screen for it, so it is SQL.
- **Keep one person out**: an owner suspends them under Members (`member.suspended`), which ends what they may do in that workspace. They can still sign in to an account that opens nothing there. *(This line said until slice 147 that the console suspends members and whole workspaces: it does neither.)*
- **Sign everyone out** *(rewritten 2026-09-24 — this said "rotate `BETTER_AUTH_SECRET`", which also destroys every second factor, §5)*: `DELETE FROM session; DELETE FROM contact_session; DELETE FROM verification WHERE identifier LIKE 'trust-device-%';`. The third because a trusted-device record lets a password skip the second factor for 30 days, and deleting sessions alone leaves it standing. In Neon's SQL Editor (the project `fortleva-prod`, on the branch the app runs on) it works as it stands, because Neon's owner role goes past the row rules. On any other PostgreSQL **run it as `app_runtime`** (the `DATABASE_URL` role): these tables are under FORCE ROW LEVEL SECURITY with policies for that role only, so there the owner's every DELETE matches zero rows and still reports success, and a role with no grant gets `permission denied`. Check the counts either way. The console shares `session`, so this covers it.
- **A member who cannot finish signing up** — their confirmation link expired (an hour) or never arrived. **Self-service since C30:** they sign in at `/login` with the password they chose; the screen says a new link is on its way, and it is mailed (at most three an hour per person — the ledger `auth_mail`). The link's page asks for that password again and confirms and signs in in one step. If they have forgotten the password, "Forgot your password?" on `/login` works for an unconfirmed account and confirms the address when it completes. **The operator's fallback**, for when neither works (mail not arriving at all — check the transport first): as `app_runtime`, with the address in LOWERCASE (Better Auth stores it that way, and the match is exact): `DELETE FROM "user" WHERE email = $1 AND NOT email_verified;` and **check that it says `DELETE 1`** — `DELETE 0` means there is no unconfirmed account at that address (it is confirmed, or it does not exist: see the next bullet). Then they sign up again. **What stops a statement here ever taking a workspace with it is the foreign key, not a query:** `member_user_id_fkey` is `ON DELETE RESTRICT`, so the DELETE fails with a key violation for anybody with a membership. *(An earlier version guarded it with `AND NOT EXISTS (SELECT 1 FROM member …)`, which does nothing here: `member` is under FORCE RLS, and as `app_runtime` with no tenant or user set it shows no rows at all, so the subquery is always empty. Never copy that pattern onto a table whose key CASCADEs.)*
- **An account somebody else signed up at a person's address** — a pre-account takeover. The report sounds like "a sign-up mail I did not ask for", "the confirmation page says that is not my password" or "an account I cannot sign in to with my own password". **Self-service since C30:** confirming an address takes the link AND the account's password, so neither the owner (no stranger's password) nor the stranger (no mailbox) can confirm it, and the stranger's password never starts working; the owner uses "Forgot your password?" — the confirmation page points there when their password is refused — which replaces the stranger's password, confirms the address and ends every session on the account. The name the stranger typed at sign-up stays on the account until the owner changes it at `/account` (possible once they belong to a workspace) — tell them to. **The operator's case:** the owner wants the account gone rather than recovered. As `app_runtime`, the address in lowercase: `DELETE FROM "user" WHERE email = $1;` — no `email_verified` filter — and read the answer: **`DELETE 1`**, the account is gone with its sessions, credential, factor and mail ledger, and the owner signs up again; **`DELETE 0`**, there is no account at that address; **a foreign-key error**, they already have a membership, so the account is in use — a founder decision, not an improvisation. *(A confirmed account whose second factor somebody else enrolled cannot arise from a pre-registration any more; for any other lost factor, `scripts/reset-two-factor.ts` below, once you know who is asking.)*
- **Before any of the scripts below** *(slice 147, C118; `docs/recovery-sheet.html` has the same on paper, for the day this file cannot be opened)*. They run on your own computer and work on production's database.
  1. Open **Windows PowerShell from the Start menu**, not the terminal inside VS Code: Claude can read that one. Type `cd D:\fortleva-live` (the folder of §11's rule), then `Set-PSReadLineOption -HistorySaveStyle SaveNothing`, so that nothing you paste is written to a file.
  2. `$env:DATABASE_URL = '…'` and `$env:PLATFORM_DATABASE_URL = '…'`: production's two, from the password manager's note `PRODUCTION settings` (§11 step 3), each between single quotes. The scripts read no settings file. Without both they stop, and also when the two name different databases.
  3. The command with `--dry-run` at the end. It changes nothing. The name it prints after `database:` must begin with the word on the recovery sheet's back, `ep-…`: the development database has another, and an account of yours in it too. Neon shows it under the project `fortleva-prod`, Connect. Then read whose account it is.
  4. The same without `--dry-run`. It says all that once more and asks for a `yes`. A password is typed at the prompt, never after the command.
  5. Close the window.

  **Be sure who is asking** before you let anybody else back in: meet them, see them on a video call, or hear it from somebody who knows them. A mail or a chat message proves nothing. Nor does the number of the phone that is lost, however long you have had it: whoever has the phone may be asking. **An agent never runs one of these against a real database.**
- **A forgotten password — a member's.** Self-service since C30: "Forgot your password?" on `/login` → a link (at most three an hour per person; each works once, for an hour) → a new password. It ends every session and every sign-in in flight; the second factor, if any, is still asked for. A signed-in person changes theirs at `/account`. **While no mail goes out** (Amazon not set up yet, or down) *(slice 147)*:

  `pnpm exec tsx scripts/new-password-link.ts --email <address> --app https://app.fortleva.se --reason "<who asked, and how you knew it was them>"`

  shows the link that button would have mailed: good once, for an hour, and shown only then. Any link made or mailed before it stops working. Hand it over where you know it is they, not in a mail or in a chat others read. Not for an account that opens the console (next), nor for an address nobody has confirmed, which using the link would confirm. Audited as `platform.password_link_made`, and in the log of each of their workspaces as `member.password_link_made`.
- **A forgotten password — the OPERATOR's (the console).** The member plane's reset declines anybody with a `platformRole` — one credential row serves both planes, and the console's password must not be settable from a mailbox — and `scripts/create-test-member.ts` refuses such a user too, so the ONLY procedure is the operator's script, never SQL by hand. Make the new password in the password manager first. Then, in a window prepared as above,

  `pnpm exec tsx scripts/reset-ops-password.ts --email <operator address> --reason "<why>"`

  with `--dry-run` at the end first. It shows whose account it is and what will end, asks for a `yes`, and only then for the new password: twice, without echo — from PowerShell or Windows Terminal, since Git Bash's mintty cannot hide input — or piped on stdin, with `--yes`. A `--password` argument is refused, because it would land in shell history. Twelve to 128 characters. The script refuses anybody who is not a confirmed `SUPERADMIN`, and a refusal changes nothing. On success, in one transaction: the credential is replaced (created if there was none; the same password opens `/login`), **every session on both planes ends**, sign-ins waiting for a code and any reset links are cancelled, and `platform.password_changed` `{via: "operator"}` is written with SYSTEM as the actor, beside `withPlatform`'s `platform.system_job` row carrying the reason. The second factor and trusted devices are untouched, so the console asks for the same code as before. **If the report says the second factor is NOT ENROLLED, sign in at `/ops/login` at once and enrol** — until then the password alone opens the console (`SECURITY.md` §3.5, the bounded window). A lost authenticator is a different script (`scripts/reset-two-factor.ts`, below). A LEAKED ops password that is still known is changed at `/account` on the app, which ends every other session on both planes.
- **A lost phone — what the app does first** *(added 2026-10-02, slice 84, founder decision C50)*. A member who still holds an unused backup code signs in with it ("Use a backup code instead" on the sign-in page, the console's too, since slice 143), and, with a second one (or the old phone), replaces the authenticator themselves on `/account` ("Replace authenticator": the code and the password — the password is checked first, so a typo spends no code). A member with neither asks an OWNER of their workspace, who resets their two-factor from Members after making sure who is asking (as above, never by the number of the lost phone) — audited (`member.two_factor_reset`), mailed, every session ended. **The operator's script below is for what neither can reach:** a sole owner with nothing left, a console principal (the app refuses both), and a member who belongs to more than one workspace (the app refuses an owner's reset of them, because the factor is the person's, not one workspace's). A lost or stolen DEVICE that is still signed in is signed out from "Your devices" on `/account`, or by an owner's "Sign out everywhere".
- **The phone lost and the backup codes too, for whom the app cannot help** *(a script since slice 147; before, four statements typed by hand that left no trace)*: the only owner of a workspace, an account that opens the console, a member of several workspaces. *(Also the answer when two-factor was turned on by somebody else: since slice 143 the account's address is mailed about it, and that mail sends the operator, and an only owner by way of support, here.)* First be sure who is asking (above). Then

  `pnpm exec tsx scripts/reset-two-factor.ts --email <address> --reason "<who asked, and how you knew it was them>"`

  In one transaction it removes the factor AND the flag that asks for it (without the second the account is locked for good, `src/auth/factor-guard.ts`), and ends every session, every trusted device, every sign-in waiting for a code and every link to a new password that nobody has used. It is written down as `platform.two_factor_reset`, and in the log of each of their workspaces as `member.two_factor_reset`. No mail goes out about it: tell them. They sign in and set it up again **at once** (`/account`, or `/ops/login` for the console), since until then the password alone opens the account. **When the password is lost too, or somebody else may know it, that comes FIRST**, by the procedures above.
- **A computer or a phone is stolen, or lost where somebody may have found it** *(slice 147)*. **A phone: first have its number blocked** by the phone company. Its lock does not protect the SIM card, and whoever has that gets every code sent by text message. If Find My (Apple), Find Hub (Google) or "Find my device" (Microsoft) was ever switched on for the device, lock it from afar as well. Then go through these in their order: **on your own computer if you still have it**, where you are signed in already; on anybody else's device in a private window, and sign out of each service at the end. With the phone gone a service may ask for a code you do not have: use its recovery code (the recovery sheet's back says where it lies), and set up a new authenticator there as soon as you have a phone of your own again.
  1. **The password manager**: a new master password (Bitwarden, on its website: Settings → Security → Master password). It signs every app out, but one that stands open can stay so for up to an hour and shows what you save meanwhile: **for that hour, whatever is new goes on paper and not into it**. Then **your mailbox**: a new password, every other device signed out, and away with what you did not set up there: forwarding, filters, people and apps with access, another recovery address or number. With your mail and your phone somebody gets into the daily account by "Forgot your password?".
  2. **Your two accounts**, each at `app.fortleva.se` → Account: "Change password", which signs every other device out, the console's too. Then "Reissue backup codes", which asks for a code from the phone. With the phone gone, change it where you are still signed in, or sign in with a backup code and then change it; and as soon as you have a phone of your own again, "Replace authenticator" (above), which makes new codes too.
  3. **GitHub, then Vercel and Neon**, before anything new goes into them: whoever is still signed in there can read it. GitHub first: it opens Vercel too, and what is pushed to `main` there is built with production's settings. At each: a new password (Vercel has none, it mails a code), every other session ended (GitHub: Settings → Sessions), and everything deleted that you did not make or no longer need:
     - keys and tokens: Neon, Account settings → API keys, and the organization's; Vercel, Account Settings → Tokens, all of them; GitHub, Settings → Developer settings, and Applications → Authorized OAuth Apps, all of them: Git keeps a token of its own on a computer, which a new password does not end;
     - other ways to sign in: passkeys, addresses and connections (GitHub: Settings → Password and authentication, and Emails; Vercel: Account Settings → Authentication, and its addresses);
     - people, invitations and SSH keys; and at Neon the branches: each is a copy of the database, with the passwords of its day.

     Then look at the last commits on `main`. Is one of them not yours, get a developer before you press Redeploy anywhere.

     Neither Neon's nor Vercel's papers name a button that ends other sessions. If you find none there, write to their support, go on, and do 4 once more when they have answered. Then the other services on the recovery sheet's back, the same way.
  4. **Could somebody get into it?** A phone that was locked keeps what is on it, and so does a computer that was locked and has its disk encrypted (the recovery sheet's back says whether it has; so does `https://aka.ms/myrecoverykey`, where a key for that computer means yes): then you are done. If it stood open, or you are not sure, take everything as read that the password manager holds and the browser was signed in to. **Begin at once: closing the database, and new keys for the services, need only a browser.** Every new value goes into Vercel and, once the hour of step 1 is over, into the password manager's two notes, `PRODUCTION settings` and `PRODUCTION backup`. What is only a random word (`BETTER_AUTH_SECRET`, `CRON_SECRET`, `JOBS_RUN_TOKEN`) comes from the password manager's generator, 50 letters and digits, or from `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. **Never from the command in §11 step 3: it makes a new encryption key as well, and that one has to stay** (§5, Rotation).
     - **The database.** In Neon's project `fortleva-prod`: Postgres database → Roles. There are three, the owner, `app_runtime` and `app_platform`; one more is not ours, so give it a new password too, and get a developer. Each one's menu → **Reset password**; then Postgres database → Computes → its menu → **Restart compute**, because a connection somebody has open already stays open until then. The app stands still from here until the two app roles' new addresses (Connect, with the role chosen and connection pooling ON) are in Vercel and you have pressed Redeploy and Promote: on the version you last promoted yourself, not simply on the newest. The owner's new address, with pooling OFF, is for the password manager alone, as `PRODUCTION DIRECT_URL`. Until that hour is over, Neon shows all three under Connect.
     - **Then `BETTER_AUTH_SECRET`**, as a leaked one (§5). It ends every second factor and every backup code: from the new secret until `scripts/reset-two-factor.ts` (above) has run for each of your two accounts, nobody with two-factor gets in, you neither. So first have a computer of your own that runs it (the recovery sheet, "The computer is gone"). While there is none, do the points below first, and as soon as the database is closed change the password of both accounts once more: a sign-in of yours that was read there would otherwise go on working for whoever has the old secret. While nobody but you has two-factor, the script does what §5's steps 2 and 3 do, and its steps 4 and 5 are left. Set your two-factor up again at once.
     - **New keys** for R2, Amazon SES, Upstash, `CRON_SECRET`, `JOBS_RUN_TOKEN` and `CRUX_API_KEY`, and Fortnox's secret once that is switched on (§10, 7); **and the old ones deleted where they were made**: at Cloudflare and Amazon an old key goes on working beside the new one. And a new VAPID pair (`scripts/generate-vapid-keys.ts`, on a computer of your own), which silences every phone until its owner turns notifications on again.
     - **The backup key**, with the disk at hand: a new, empty folder with a new key, and delete the old folder (§5). Is the disk gone too? Then all that was in Fortleva at the last backup counts as read, the files with it.
     - **The development database**, whose passwords stand in `.env.local`: the same at Neon in the development project, and the three addresses in GitHub's Actions secrets with it. Production's own stand in no file if §11's rule was kept.
     - **What may have been read until then**: with the old addresses the whole database, with R2's key the files, and with the encryption key every login in the vault. That key cannot be replaced yet (§5, Rotation), so count every login as read, and change them where they are used. `SECURITY.md` §9.5 says whom to tell: each workspace concerned within a day, and IMY within 72 hours.
     - **When all that is done, look inside Fortleva for whoever you did not invite:** under Members the people and the invitations nobody has used yet, and the contacts of each client. Suspend them, revoke them, end their access. An account that opens the console stands on no page: in Neon → `fortleva-prod` → SQL Editor, on the branch the app runs on, `SELECT email FROM "user" WHERE platform_role IS NOT NULL;` must name yours and no other. Is there another, get a developer.
- **A colleague's computer or phone is stolen** *(slice 147)*: an owner presses "Sign out everywhere" for them, under Members. Then they choose new passwords themselves, for their mailbox first and then here ("Forgot your password?", which asks for no code). With the phone gone, an owner presses "Reset two-factor" there **after that and not before**: until they have set it up again, the password alone opens their account. If the device stood open and they may invite people, look for whoever nobody here invited, as in the last point above.
- Storage compromised: a new R2 key, and the old one deleted at Cloudflare (§5); presigned URLs are ≤ 15 min (PUT) / 60 s (GET).
- **"I never get any email from Fortleva" — lift a block** *(added 2026-10-08, slice 103, founder decision C71 (e), (f))*. An address that bounced for good, or whose owner pressed "spam" on one of our mails, gets NO mail from any workspace — password resets and sign-in codes included — and the agency sees "Emails to this address aren't being delivered" beside the person. **Only support lifts it, and only on the person's own request** (an agency never can: one agency's unblock is every agency's reputation). Check first that the reason is gone — the mailbox exists again; the person really wants mail again: `pnpm exec tsx scripts/lift-mail-block.ts --email <address> --reason "<who asked, when, why>" --dry-run` prints what is on the list (`COMPLAINT` means they pressed spam) and the database it read. Then BOTH, or SES keeps refusing it: (1) the same command without `--dry-run`, with the target database's `PLATFORM_DATABASE_URL` and `DATABASE_URL` in the shell — it asks for a `yes` and removes the row in one AUDITED transaction (a `platform.system_job` row naming the address and your reason; never a hand-typed `DELETE`, which leaves no trace of who unblocked whom); (2) `aws sesv2 delete-suppressed-destination --email-address <address> --region eu-central-1` (or SES console → Suppression list) — the script prints it. A typo'd address needs neither: the agency fixes the person's address, and the new one is mailed. Next mail goes out normally; if it bounces again, it is blocked again.

## 9. Amazon SES go-live *(added 2026-10-08, slice 103 — ARCHITECTURE.md ARC-09, founder decision C71)*

Until this is done, production sends no mail at all: every send is refused, loudly. **For you alone (§11, part 1) steps 1, 2 (a) and 8 are enough. The others come before the first client (§11, steps 19 and 20), in this order: 2 (b), 3, 4, 5, 7, then the deployment and 6, then 9.** Every resource stands in **`eu-central-1`** (Frankfurt; `AMAZON_SES_REGION`): look at the region at the top of Amazon's page before each step.

1. **The sending identity.** SES → Configuration → Identities → **Create identity** → **Domain**, `mailer.fortleva.se` (ARC-09: never the apex; founder decision C98 moved it from `mailer.naxdor.com`, which was never set up — the older eu-west-1 `send.naxdor.com` identity is Naxdor's own and untouched). On the same form: **Use a custom MAIL FROM domain**, so that it is `bounce.mailer.fortleva.se`, and Easy DKIM with RSA 2048, as proposed. It then shows the records to make: three `CNAME` for DKIM, one `MX` and one `TXT` for the MAIL FROM. Make them at Vercel: Domains → `fortleva.se` → DNS Records → **Add record**, where **a Name is written without `.fortleva.se` at its end** (`bounce.mailer`, `<…>._domainkey.mailer`) and the MX's priority stands under More. And one of your own: the Name `_dmarc.mailer`, `TXT`, `v=DMARC1; p=none`. (With `rua=mailto:…` in it a mailbox would get reports, but one at another domain only when that domain allows it in a record of its own: leave it out.) Wait until SES says "Verified", which can take a night.
2. **Whom it may mail.** A new account stands in Amazon's sandbox: 200 mails a day, one a second, and only to addresses that have been verified there.
   - **(a) For you alone:** verify your own two, the daily one and the console's: Create identity → **Email address**. Amazon mails a link to it, good for 24 hours.
   - **(b) Before the first client: production access.** SES → Account dashboard → **View Get set up page** → **Request production access**: Transactional; Website URL `https://app.fortleva.se`. The first answer comes within 96 hours. If they ask what it is for: mail to your clients' people about their own work with you, one receiver at a time, and an address that bounces or complains is never mailed again (steps 4 to 7 see to that). **Invite no client before they have said yes:** a mail to anybody else is refused. An invitation says so at once; what Fortleva sends by itself is given up after about two hours (Settings → Preferences lists it, with "Send again").
3. **Amazon's own list of addresses that get nothing more: for complaints, NOT for bounces.** It is on for both from the start: SES → Configuration → Suppression list → Account-level settings → **Edit** → Suppression reasons, complaints only. C71 (e): whoever pressed "spam" gets nothing more, whatever sends it. Not bounces, because the address Amazon would put on its list is the one the bounce's report names, its `Final-Recipient`, which a forger can write, and Amazon does not say that it checks it. Every later mail to that victim would then come back as a genuine `OnAccountSuppressionList` bounce, and Fortleva would block them for every workspace. Nothing is lost: Fortleva itself blocks the address a mail was SENT to. *(Until slice 149 this waited for a trial with a report written by hand, step 9 (c). That is for somebody who knows how, and nothing waits for it.)*
4. **The feedback topic.** SNS → Topics → Create topic → **Standard** (not FIFO), `fortleva-mail-feedback`. Leave Encryption off: with it, Amazon's mail service could write to the topic only with a key of your own. Open **Access policy** (method Advanced, if it asks) and put this in place of what stands there, with your account's number (twelve digits, at the top right of Amazon's page) for each `<account>`:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": { "Service": "ses.amazonaws.com" },
       "Action": "sns:Publish",
       "Resource": "arn:aws:sns:eu-central-1:<account>:fortleva-mail-feedback",
       "Condition": {
         "StringEquals": { "AWS:SourceAccount": "<account>" },
         "ArnLike": { "AWS:SourceArn": "arn:aws:ses:eu-central-1:<account>:*" }
       }
     }]
   }
   ```

   It lets only Amazon's mail service write to the topic, and only for YOUR account: without the condition another account's genuine bounces could be published here (the app refuses those too, `src/mailer/sns.ts`, but this is the first belt). The app's own key (step 8) cannot write to it either.

   **Then the topic's signature, before anything subscribes.** Fortleva takes only the newer one, and Amazon names a command for it and no button. Open **CloudShell**, the `>_` in the bar at the top of Amazon's page, which needs nothing installed, and type, as one line,

   `aws sns set-topic-attributes --region eu-central-1 --topic-arn <the topic's ARN> --attribute-name SignatureVersion --attribute-value 2`

   It answers with nothing when it worked. The topic's ARN is `AMAZON_SES_FEEDBACK_TOPIC_ARN`: keep it out of the repository and CI logs, it names the account.
5. **A queue for what the app refuses at the door:** SQS → Create queue → **Standard**, `fortleva-mail-feedback-dlq`, in the same region, its message retention period 14 days. Under **Access policy** (method Advanced), in place of what stands there:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": { "Service": "sns.amazonaws.com" },
       "Action": "sqs:SendMessage",
       "Resource": "arn:aws:sqs:eu-central-1:<account>:fortleva-mail-feedback-dlq",
       "Condition": { "ArnEquals": { "aws:SourceArn": "arn:aws:sns:eu-central-1:<account>:fortleva-mail-feedback" } }
     }]
   }
   ```

   SNS treats any answer but a 5xx or 429 as final and drops the message: this queue is where a message the app refused stays visible: any 4xx (not ours, badly signed, too old — and a 404 or 413 if the env or the topic is misconfigured), and a 5xx once SNS's retries ran out (a database outage, a spent certificate budget). An event the app READ and declined — another account's mail, a mail with more than one recipient, a bounce subtype it does not record — is answered 200 and is only in the server log, as a `[mail-feedback]` line with the reason and no address. Nothing reads the queue automatically: look at it after the trial (step 9) and whenever bounces seem to stop. A lost bounce heals itself: the next mail to that address bounces again.
6. **First `AMAZON_SES_CONFIGURATION_SET` and `AMAZON_SES_FEEDBACK_TOPIC_ARN` in Vercel, Redeploy and Promote** (§11 step 20; the other mail settings have stood there since its step 13), or the webhook answers 404 and the confirmation is lost. THEN subscribe: the topic → Create subscription → HTTPS → `https://app.fortleva.se/api/mail-feedback` exactly (no trailing slash: `/api/mail-feedback/` is a sign-in redirect), **raw message delivery OFF**, **Redrive policy (dead-letter queue)** → Enabled → the queue from step 5, and a delivery retry policy longer than the default (e.g. 10 retries over 20 minutes) so a short database outage does not send real bounces to the queue. The app confirms the subscription itself (log line `[mail-feedback] subscription to the feedback topic confirmed`); the console then says "Confirmed". If it stays "Pending", "Request confirmation" sends it again.
7. **Route the events.** SES → Configuration sets → Create set, `fortleva` (its name is `AMAZON_SES_CONFIGURATION_SET`). Then in that set **Event destinations** → **Add destination** → tick **Hard bounces** and **Complaints** → Next → **Amazon SNS**, a name, Event publishing on, the topic of step 4 → Next → **Add destination**. (An identity's own notifications to the same topic work too: the app reads both shapes.) Last, the mails Amazon itself would send you about each bounce: Identities → `mailer.fortleva.se` → Notifications → **Email Feedback Forwarding** → Disabled. They stop only for mail that names the configuration set, as Fortleva's does from step 6 on.
8. **The sending key.** IAM → Users → Create user `fortleva-ses-sender`, without access to the console and without any permission. Then open it → Permissions → Add permissions → **Create inline policy** → JSON: this, and nothing else beside it (your account's number in place of both `<account>`):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": "ses:SendEmail",
       "Resource": [
         "arn:aws:ses:eu-central-1:<account>:identity/*",
         "arn:aws:ses:eu-central-1:<account>:configuration-set/fortleva"
       ],
       "Condition": { "StringLike": { "ses:FromAddress": "*@mailer.fortleva.se" } }
     }]
   }
   ```

   The condition is what makes a leaked key useless for anything else (ARC-09): it sends as an address of ours or not at all, and does nothing but send. `identity/*`, and not our domain alone, because in the sandbox Amazon asks about the RECEIVER's address as well, which is an identity there too: several developers have met "not authorized" for that, though Amazon's own pages do not say it. Then Security credentials → **Create access key** → `AMAZON_SES_ACCESS_KEY_ID` / `AMAZON_SES_SECRET_ACCESS_KEY`. *(Short-lived credentials — Vercel OIDC to an IAM role — are the better shape and are owed, PLAN §0.)*
9. **Try it.** (a) From Members, invite **a third address of your own**, neither of your two: the daily one is in the workspace already, and the console's is to belong to none. The mail arrives, and its headers say `dkim=pass` for `mailer.fortleva.se`. Then revoke the invitation. On the first clients' weekly summary that reaches you (or one sent to a test contact of your own), the DKIM signature's `h=` tag lists `list-unsubscribe` and `list-unsubscribe-post` (RFC 8058 §4; if it does not, tell Claude: the one-click stop would then not be trusted by mailbox providers). (b) Invite `bounce@simulator.amazonses.com` and `complaint@simulator.amazonses.com` (Amazon's mailbox simulator): within a minute Members shows beside each pending invitation "Emails to this address aren't being delivered". In Neon → `fortleva-prod` → SQL Editor, on the branch the app runs on, `SELECT email, reason, source FROM email_suppression WHERE email LIKE '%@simulator.amazonses.com';` shows a `HARD_BOUNCE` and a `COMPLAINT`, both from `ses-sns`. If nothing appears, read the server log's `[mail-feedback]` lines and the queue of step 5. Then revoke both invitations and lift both blocks with the script (§8 step (1) — Amazon's own list does not take the simulator's addresses, so its step (2) answers NotFound). (c) The clients' weekly summary is ON by default (C69 (d)): the first Monday after this goes live mails every client person with anything waiting — switch it off in Settings → Preferences first if that is not wanted.

## 10. The Fortnox connection *(added 2026-10-13, slice 114 — founder decision C89; design `docs/research/2026-10-12-slice-114-fortnox-connection-design.md`)*

A workspace's owner connects its Fortnox company from Settings → Invoicing → Fortnox; from slice 114b on, Fortleva sends the bookkeeping file's entries there every night. Fortleva connects as a Fortnox **service account**: one of the company's system administrators approves it once, and Fortleva's tokens come from the app's own secret plus the company's TenantId — **nothing per workspace is stored that could reach Fortnox on its own**.

1. **Before anything reaches a real company: Fortnox's written consent.** Their Developer Agreement (2021-06-10) §5.2 forbids using the API for a product "competing with Fortnox current or future products", and §5.7 has a use outside those limits wait for their written consent. Fortleva issues invoices; Fortnox sells invoicing. Until they reply yes, production keeps `FORTNOX_TRANSPORT` unset (off).
2. **Developer access.** Naxdor, a Fortnox customer, asks Fortnox's support to add the developer portal (free). Up to 30 sandbox test companies can be made there.
3. **TWO integrations** (the design review's S1 — the secret is a root credential for every connected company):
   - a **TEST** integration, whose consents come only from sandbox test companies — its id and secret may sit in a developer's `.env.local` with `FORTNOX_TRANSPORT=live`;
   - a **PRODUCTION** integration, whose id and secret live ONLY in production's environment (Production scope; never Preview, never `.env.local`, never GitHub Actions — a future sandbox smoke there masks `base64(id:secret)` and every TenantId with `::add-mask::`, AGENTS.md).
   For each: leave it **hidden** (unlisted — customers find it by its client id; publishing in Fortnox's marketplace is C5, later); scopes **bookkeeping, companyinformation, inbox, connectfile** (not `settings`); redirect URI **`<APP_URL>/settings/invoicing/fortnox/callback`** exactly; **service accounts enabled** ("Only administrator"); **"PKCE required" ON** (Fortleva always sends S256; with the toggle on, a code lifted from a request log is useless).
4. **What the company needs** (the card lists it): Fortnox's integration add-on (189 kr/month; in the Mellan+ and Stor+ plans), Bokföring, a voucher series of its own marked **manual** (the Bookkeeping card's series, default `F`), and each financial year the entries fall in. The organisation number on the workspace's company card must be the Fortnox company's — Connect refuses another.
5. **Turning it on in production**, once (1) is answered yes: the production integration's `FORTNOX_CLIENT_ID` / `FORTNOX_CLIENT_SECRET` and `FORTNOX_TRANSPORT=live`, Production scope only; redeploy; connect Naxdor from Settings → Invoicing (a code, Fortnox's consent screen, back) and press "Is Fortnox ready?". Every owner gets an email at a connect and a disconnect.
6. **Two things to try on the sandbox before production** (UNCONFIRMED in Fortnox's documentation): (a) whether revoking the code exchange's refresh token — which Fortleva drops unread today — leaves the service consent alive (if yes, revoke it in `exchangeCode`); (b) whether a service consent survives a rotation of the integration's secret.
7. **Rotating the secret.** In Fortnox's developer portal, issue a new secret for the integration; set it as `FORTNOX_CLIENT_SECRET`; Redeploy and Promote. If (6b) shows consents do NOT survive, every connected workspace turns BROKEN (`CONSENT_GONE`) at the next night, and an owner of each reconnects — plan it with them.
8. **Disconnecting** stops sending at once (it is the kill switch); to remove Fortleva from Fortnox entirely, a system administrator removes it in Fortnox under *Manage integrations*. **The platform-wide kill switch** is `FORTNOX_TRANSPORT` unset. *(Slice 114c, C90 (c), (d):)* after a disconnect, the entries already in a Fortnox file and not yet sent wait on the Bookkeeping page's **Waiting for you** card: each file's never-sent entries download as an SIE of just those (oldest file first; then again from the file's row, "Not sent (SIE)" — import it ONCE), any of them can be marked **Booked by hand**, and one whose answer never came says where to look in Fortnox and is marked Booked by hand or **Not in Fortnox**; a later connection — even to the same company — never sends them. With the transport unset the connected company's NEW entries still go in no file at all until an owner disconnects (the security review of 114b, its 2) — so unsetting it is a pause, and a long one should be a disconnect. **No `live`, sandbox included, outside throwaway workspaces, before step 11 (a)–(c) are confirmed** — and production waits for Fortnox's written consent anyway (step 1).
9. **A company "already connected to another workspace"** (only one live connection per Fortnox company): the other workspace's owner disconnects it. If that workspace is gone or its owners unreachable, support marks its row DISCONNECTED — the platform role, in one audited transaction (a `platform.system_job` row naming the workspace and the reason), never a hand-typed `DELETE`.
10. **The nightly send** *(slice 114b)* runs in `POST /api/jobs/run` (45 seconds a run): for each connected workspace it books what is owed, in order, and — once the workspace's day has turned and nothing is owed — makes the night's file of the connected company's new entries and sends it. **Once connected, those entries go to Fortnox ONLY**: Make file offers only another company's (an org. number the connection is not), and a Fortnox file's SIE is never downloadable (importing it too would book twice). A stop is shown on the Bookkeeping page (which entry, why, Fortnox's own words); it retries every run, except a consent removed, a licence gone or a changed company, which wait for an owner's reconnect. *(Slice 114c, C89 (c), (e), C90 (a), (b):)* the workspace's **owners are told** — once per stop, then every **Monday at 08:00** workspace time while it lasts (inbox, and email as each owner's email setting allows), and a note in their inbox when it works again. The entry a stop is at can be marked **Booked by hand** on the page (only that one — Fortleva sends every other by itself), and a voucher whose PDF never attached, a day on, **PDF attached by hand**.
11. **To check on the sandbox before production** (each UNCONFIRMED in Fortnox's documentation; the client in `src/integrations/fortnox/live.ts` follows the research in the design doc §0): (a) `POST /3/vouchers?financialyear=` answers `{"Voucher":{"VoucherNumber",…}}` and takes amounts as JSON numbers with two decimals; (b) `GET /3/voucherseries/F?financialyear=` gives `NextVoucherNumber` (a reconcile starts there); (c) `GET /3/vouchers/F/{n}?financialyear=` gives the voucher's `Comments` (the marker `Fortleva <entry id>`); (d) `POST /3/inbox?path=inbox_v` (multipart `file`) answers `{"File":{"Id"}}`, and `POST /3/voucherfileconnections?financialyear=` connects it — one file to one voucher; (e) what Fortnox answers for a locked period, an inactive account and a series not manual (today they show as "Fortnox said: …"). Book a handful into a sandbox company, check them in Bokföring → Verifikationer, then delete the sandbox company. **(a)–(c) are what "never booked twice" rests on** (a lost answer is looked for by number and, when not found, asked again — the security review of 114b, its 4): confirm them before `live` anywhere, and that `NextVoucherNumber` moves on the moment a voucher is made.
12. **A voucher whose answer was lost** (a timeout): it is SENDING on the page until a later run finds it by number — never booked twice. If a disconnect came in between, the page says where to look (series F from the number it shows, the comment `Fortleva <ref>`): found → Booked by hand; not there → Not in Fortnox, and it downloads with the rest (slice 114c).

## 11. Going live for Naxdor on `fortleva.se` *(added 2026-10-15, slice 122, founder decision C98; in two parts since 2026-12-27, slice 149, C118)*

**Part 1, steps 1 to 18, is Fortleva for you alone:** your clients, tasks, hours and logins in it, and nobody else with a way in. It takes two or three evenings, with a night after the first, in which the domain becomes known. **Part 2, steps 19 to 22, lets the first client in**, whenever you want that. All of it is yours to do: it is accounts, payments and secrets. The development database is not touched, and stays for testing.

**What it costs** (prices of 2026-12-27): Vercel Pro, 20 dollars a month. Neon's Launch plan, about 20 dollars a month for its smallest computer, awake around the clock (step 8), and more in a month in which it had to grow; what is stored comes on top, little at first. Cloudflare R2, Upstash and Amazon's mail go by use, cents at Naxdor's size. The domain, once a year.

**Every account on the way** gets a password of its own from the password manager (Vercel has none: it mails a code), and two-factor with the authenticator app before anything else is done there: whoever gets into one of them gets into Fortleva. Its recovery code goes into the password manager too, **all but the password manager's own, which cannot lie in itself: that one goes on paper** (step 4). The same for GitHub and for the Amazon account you have, if they are without. (Vercel asks an authenticator app of everybody from 20 January 2027.)

**A folder of its own for production** *(slice 149)*. What you do there then uses what stands on GitHub and has passed its tests, and not what Claude is in the middle of in `D:\fortleva`; and no settings file of the development database lies beside it. Once, in any PowerShell window:

```powershell
git clone https://github.com/azcheema/fortleva D:\fortleva-live
cd D:\fortleva-live
pnpm install
pnpm exec prisma generate
```

Never open it in VS Code, never let Claude work in it, and never put a file with settings in it.

**The rule for every step in a window:** production's values stand in the password manager and in that window, nowhere else. Open **Windows PowerShell from the Start menu**, not the terminal inside VS Code (Claude can read that one), and begin with

```powershell
cd D:\fortleva-live
Set-PSReadLineOption -HistorySaveStyle SaveNothing
```

PowerShell otherwise writes every line you type, secrets too, to a file that stays when the window is closed. Give the commands **one line at a time**, and read what each answers. Values go between **single quotes** (`$env:X = 'postgresql://…'`). Never do any of this inside a Claude session, which would keep it. When you stop, close the window.

### Part 1: only you

**A. What needs a night**

1. **Vercel and the domain.**
   - **Vercel:** an account, a **team**, and the plan **Pro** for that team. A personal Hobby scope is another place, from which the domain and the project would have to be moved.
   - **Register `fortleva.se`** with any Swedish registrar.
   - **Switch DNSSEC off there, if it is on.** Some registrars switch it on by themselves for every `.se` (Loopia does). Vercel's name servers do not have it, and with it left on nobody finds the domain. It is off when `Resolve-DnsName fortleva.se -Type DS`, in any PowerShell window, answers with a line of the type `SOA` and none of the type `DS`.
   - **Vercel → Domains → Add Existing** → `fortleva.se`. (No such button there? Then step 5 first, and add it under the project's Settings → Domains.)
   - Only then, at the registrar, the domain's **name servers**: `ns1.vercel-dns.com` and `ns2.vercel-dns.com`, and no others beside them. From here on every record stands in Vercel's DNS (ARC-11). The next day `Resolve-DnsName fortleva.se -Type NS` must name those two.
2. **Your two addresses, and as much of Amazon's mail as you need alone.**
   - **Two accounts in Fortleva, because the app itself cannot let one for everything back in** (§8): the daily one owns the workspace, the other opens the console and nothing else. One mailbox can hold both, if it delivers a +name: `you@…` for the daily work and `you+word@…` for the console, with a word of your own that stands nowhere public. **Send a mail to the +name first**, and see that it arrives. An address cannot be changed later.
   - **Amazon:** §9, step 1 and step 2 (a), the domain it sends from and these two addresses. That is enough for Fortleva to reach YOU: a forgotten password, a reminder, a night in which something failed.

**B. Secrets, and what brings you back**

3. **One note with all of production's settings.** In the password manager, a secure note `PRODUCTION settings` with these lines. The steps below fill in what is missing, without quotation marks and without a space after the `=`. Step 13 gives the whole note to Vercel, which never shows such a value again: so the note is what you have, and whatever is changed at Vercel later is changed here too.

   ```
   APP_URL=https://app.fortleva.se
   OPS_URL=https://ops.fortleva.se
   FIELD_ENCRYPTION_KEY=
   FIELD_ENCRYPTION_KEY_ID=
   BETTER_AUTH_SECRET=
   CRON_SECRET=
   JOBS_RUN_TOKEN=
   WEB_PUSH_VAPID_PUBLIC_KEY=
   WEB_PUSH_VAPID_PRIVATE_KEY=
   WEB_PUSH_SUBJECT=mailto:
   DATABASE_URL=
   PLATFORM_DATABASE_URL=
   R2_ACCOUNT_ID=
   R2_ACCESS_KEY_ID=
   R2_SECRET_ACCESS_KEY=
   R2_BUCKET=fortleva-prod
   UPSTASH_REDIS_REST_URL=
   UPSTASH_REDIS_REST_TOKEN=
   MAIL_FROM_NAME=Fortleva
   MAIL_FROM_ADDRESS=no-reply@mailer.fortleva.se
   AMAZON_SES_ACCESS_KEY_ID=
   AMAZON_SES_SECRET_ACCESS_KEY=
   MAIL_SEND_TO_ANYONE=1
   ```

   Six of them are made here, in a window (the rule above). Each command prints whole lines for the note:

   ```powershell
   node -e "const k=e=>require('crypto').randomBytes(32).toString(e); console.log('FIELD_ENCRYPTION_KEY='+k('base64')); for (const n of ['BETTER_AUTH_SECRET','CRON_SECRET','JOBS_RUN_TOKEN']) console.log(n+'='+k('base64url'))"
   pnpm exec tsx scripts/generate-vapid-keys.ts
   ```

   Once, and never again: a second time makes others. `FIELD_ENCRYPTION_KEY_ID` is a name of your choice for the first of them, from letters, digits and dashes, 32 at most, like `prod-2027-01`. And after `mailto:` goes a mailbox you read: there Apple and Google write when something is wrong with Fortleva's notifications.
4. **What can never be made again, before anybody signs in.** Lose `FIELD_ENCRYPTION_KEY` and every login in the vault is gone for good; lose `BETTER_AUTH_SECRET` and everybody's two-factor is; and neither is changed as routine (§5).
   - Give each of the two **an entry of its own** in the password manager, besides the note: the key as its password, and for the first its name as the user name. Of a password it keeps the earlier ones, should one be written over by mistake; of a note it keeps nothing.
   - Write both, and the key's name, once more **on paper, by hand** (§5 says how). Under them goes the password manager's own recovery code (Bitwarden: Settings → Security → Two-step login → **View recovery code**).
   - Give somebody you trust **Emergency access** to the password manager (Bitwarden: Settings → Emergency access; it takes Premium, and theirs can be free).
   - **Print `docs/recovery-sheet.html`** on both sides of one sheet. It says what to do when a phone, a password or the computer is gone, and its back, filled in by hand, where everything lies. Write in what you have so far; step 15 fills in the rest and proves both copies.
   - **This computer:** its disk encrypted (Settings → Privacy & security → **Device encryption**: On), and locked whenever you leave it. The phone: a code of its own. What a thief finds locked stays shut, and what stands open has been read (§8).

**C. Vercel**

5. **The project.** In that team **New Project** → GitHub, where Vercel is to see **only the repository `fortleva`** → `azcheema/fortleva`, Next.js. `vercel.json` already has the build command, the region (**Frankfurt, `fra1`**) and the two timers. The first deployment FAILS, as it should: production is not built without its settings (step 13). Then, in the project's Settings:
   - Functions: **Fluid compute** ON, as it is in a new project. The hourly run may take 800 seconds.
   - Environment Variables: **`ENABLE_EXPERIMENTAL_COREPACK`** = `1`, for all environments, so that Vercel uses the pnpm version the repository names; and **Enable access to System Environment Variables** ticked.
   - Advanced: **Skew Protection** ON, its maximum age raised from 12 hours to **7 days**, counted from when a version was BUILT. A page somebody has open then goes on talking to the version that drew it, and a release does not load it anew under what they are typing.
6. **The addresses.** Settings → Domains: **`app.fortleva.se`** (the app, and later your clients' portal), **`ops.fortleva.se`** (the admin console), and **`fortleva.se`** with **Redirect to** `app.fortleva.se`. Vercel makes their DNS records itself.
7. **Nothing goes live by itself** (§12). Settings → Environments → Production → Branch Tracking → **Auto-assign Custom Production Domains** OFF. Every push to `main` is then built, and serves nobody until you press **Promote**, after its database changes are in. (Look here again whenever you have gone back to an older version: §12.)

**D. The database**

8. **Neon.** A **new project** `fortleva-prod` on the **Launch** plan, region **AWS Europe Central 1 (Frankfurt)**. Open "Postgres database" on that form and set the **Postgres version to 18**: on 17 step 9 stops halfway. A project of its own, not a branch of the development one, so that no test and no test password can ever reach it. Then **Connect**, with the role `neondb_owner` and **Connection pooling OFF** (it is on by itself; the host must NOT contain `-pooler`), and save that address in the password manager as an entry of its own, `PRODUCTION DIRECT_URL`. It is no line of the note: the owner of the tables never runs the app. A release that changes the database needs it (§12), and the word PRODUCTION is what keeps it apart from the development database's.

   **Then three settings in that project, so that a mistake can be taken back** (§4): Settings → Postgres → **History window**: 7 days, Save. The branch's Backup & Restore page → **Edit schedule** → Daily, kept 35 days. Branches → the branch → **Protect**: nobody deletes it then, nor the project with it, and a branch made from it gets passwords of its own.

   **And three, so that it is there when somebody comes, for about the price above.** The branch → Postgres database → **Computes** → **Edit**: **scale to zero** OFF, and the size at its smallest, **0.25**, because the size sets the price. If it asks for two, 0.25 as the smallest and 1 as the largest: it then grows by itself while there is much to do, and an hour at 1 costs as much as four at 0.25. Save. With scale to zero ON it would go to sleep after five minutes without work, which is just how often the mail timer comes, and whoever came next would have to wait until it is awake: the development database once gave no answer for five seconds. And it would save next to nothing, since the timer has it awake nearly all the time. Then Settings → Postgres, where the History window was → the **update window**: an hour when nobody works, Sunday at three in the morning, say. In that hour Neon restarts the database, about once a month and for a few seconds. It says so beforehand, but only in its console, and you need do nothing.
9. **Fill it.** In a window (the rule above), one line at a time:

   ```powershell
   $env:DIRECT_URL = '<PRODUCTION DIRECT_URL>'
   pnpm exec prisma migrate status        # it must name the NEW project's host, and list every migration as not yet applied
   pnpm exec prisma migrate deploy        # every table, every rule about who sees what, and the app's two roles
   pnpm exec prisma db seed               # the list of permissions and the roles made of them
   pnpm exec tsx scripts/set-role-passwords.ts    # passwords for the two roles; shows the two addresses the app signs in with, once
   $env:DATABASE_URL = '<the first of them>'
   $env:PLATFORM_DATABASE_URL = '<the second>'
   pnpm exec tsx scripts/first-accounts.ts --owner <daily address> --operator <console address> --name "<your name>" --workspace "Naxdor" --dry-run
   ```

   **Save the two addresses in the note at once** (each is one line, also where the window breaks it), and write the word after the `@`, which begins with `ep-`, on the recovery sheet's back, without the `-pooler` at its end: by it you will know that a command works on production. Run `set-role-passwords` once. A second time makes both addresses dead that moment: then save the new ones over the old.

   **Read both of your addresses (step 2) letter by letter** in what the last command shows: they cannot be changed later. It makes nothing yet.

   Then make a password for each account in the password manager, and run the last command again without `--dry-run`: it asks for both, hidden, and shows neither. The workspace starts with Invoicing, Contracts, Reports and Client portal switched off, so that nothing reaches a client before you want it to.

   If a `prisma` command fails with **`spawn UNKNOWN`**, Windows' Smart App Control has blocked Prisma's engine (it did on this computer on 2026-10-06): stop there and run the same steps from another computer, or ask Claude to WRITE a script file for the blocked step, and run that file yourself in your own window (never give Claude a production value). If `migrate deploy` stopped halfway on a wrong Postgres version, nothing is in it yet: take the protection off (Branches, the branch's menu, **Set as unprotected**), delete the project, and start step 8 again.

**E. Storage, limits, the sending key, and all of it into Vercel**

10. **Cloudflare R2.** It wants a subscription with a means of payment first, though 10 GB are free. R2 → Overview → **Create bucket** `fortleva-prod`, and under Location **Specify jurisdiction** → **European Union**: that can never be changed. Then the bucket's Settings → **CORS Policy** → Add CORS policy → JSON:

    ```json
    [{ "AllowedOrigins": ["https://app.fortleva.se"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type", "content-length"], "MaxAgeSeconds": 3600 }]
    ```

    Without it every upload fails, because the page sends the file straight to R2. Then R2 → Overview → Account Details → API Tokens, **Manage** → **Create Account API token**: **Object Read & Write**, for that one bucket only, with no end date. It shows the key's id and its secret, once; the account id stands under Account Details. Three lines of the note.

    **Try it before you go on**, since Fortleva has never used R2: in a window (the rule above) the four `R2_` lines as `$env:R2_ACCOUNT_ID = '…'` and so on, then `pnpm exec vitest run src/storage/transport.test.ts`. It uploads small files under `contract-test/`, reads them back, sees that a wrong one is refused, and deletes them. It must end with everything passed and nothing "skipped", which would mean that one of the four is missing.
11. **Upstash.** Redis → **Create Database**: primary region **Frankfurt (`eu-central-1`)**, the plan **Pay as You Go** and not the free one, whose monthly number an attacker could use up, and a monthly **budget** of a few dollars, which mails you before it is reached. Never the development one. Two lines of the note: the REST URL, and the **Token**, not the Readonly Token.
12. **Amazon's sending key:** §9, step 8. Two lines of the note.
13. **The note into Vercel.** The project → Settings → Environment Variables → Add New: paste the whole note into the **Key** field, and Vercel makes one variable of each line. Look at every one before you save: environments **Production ONLY**, because a preview must never have these, and the kind **Secret**, as it proposes. None may be empty.

    Not in the note, on purpose: `DIRECT_URL` (step 8); the two settings of part 2; `FORTNOX_TRANSPORT`, until Fortnox has said yes (§10); the website speed charts' two ("Afterwards", below). §1 explains each name.

**F. The first evening in it**

14. **Deploy.** `main` can have moved on since step 9: first §12, steps 1 to 3. Then Vercel → Deployments → the one of the commit that `git log -1 --oneline` names in that window → its menu → **Redeploy**, and when that is ready, its menu → **Promote** (step 7).
15. **First sign-in, both accounts the same evening:** until two-factor is on, a password alone opens its account. `https://app.fortleva.se/login` with the daily one → Account → set up two-factor. `https://ops.fortleva.se/ops/login` with the other: it asks for it by itself. Save the backup codes of both in the password manager, as text: a picture of them, or a note on the phone, is gone with the phone. **Both addresses must now have got a mail, "Two-factor authentication is on for your Fortleva account".** What Fortleva has to tell you about itself goes to the console's address alone, so if nothing came there, look first whether Amazon calls it verified (step 2). Then save one real login (Vault → **Add one of our own logins**) and **prove both copies of the two keys** (§5), in a window begun as the rule above says:

    ```powershell
    $env:DATABASE_URL = '<from the note>'
    $env:PLATFORM_DATABASE_URL = '<from the note>'
    pnpm exec tsx scripts/check-keys.ts    # paste them from their two entries (step 4)
    pnpm exec tsx scripts/check-keys.ts    # once more, and type what is on paper
    ```

    Then fill in the rest of the recovery sheet's back, all but the uptime checks and the backup (steps 17 and 18).
16. **Try it.**
    - A file: upload one on the page Files, and open it. If it does not go up, look at the CORS policy (step 10).
    - Mail: sign out, press "Forgot your password?" and give the daily address. The mail comes within a minute, and its headers say `dkim=pass` for `mailer.fortleva.se` (Gmail: Show original). You need not use its link.
    - The timers: Vercel → the project → Observability → Schedules → **Cron Jobs** has `/api/jobs/outbox` every five minutes and `/api/jobs/run` every hour, and their logs answer 200.
    - The doors: `https://ops.fortleva.se/ops/login` is the console's sign-in, and `https://app.fortleva.se/ops` is a 404. Anybody can make an account at `/signup`; it opens nothing until somebody invites it.
17. **Somebody outside who watches** *(slice 146)*. Fortleva mails you when a part of its hourly work keeps failing, but it cannot tell you that it is down, or that mail itself is what is broken. Take an uptime service: UptimeRobot's free plan asks an address every five minutes, and asks again from elsewhere before it writes to you, since a single slow answer is no outage. Give it `https://app.fortleva.se/api/health`. Nothing about your clients is sent to it or stands in the answer. **On the first day it says `jobs` until the first hourly run has finished**, up to an hour after the first deployment: begin after that. It has a line of its own on the recovery sheet's back.
18. **The first backup, and the whole way back once** *(slice 148)*. Within the first week make a backup (§4, "Making a backup"), with its trial at the end; a mail reminds you of it on a Monday if there is none. Then bring it back once, so that the day it is needed is not the first time: §4, "Trying it for real". Now every line on the recovery sheet's back can be filled in: put it with your passport.

### Part 2: before the first client

19. **Ask Amazon to let you out of its sandbox**, about a week ahead: §9, step 2 (b). **Invite no client before it has said yes**: their invitation would be refused, and every mail about their work with it.
20. **Let Amazon tell Fortleva which addresses do not work:** §9, steps 3, 4, 5 and 7. Then two new lines, in the note and in Vercel (Production only), Redeploy, Promote:

    ```
    AMAZON_SES_CONFIGURATION_SET=fortleva
    AMAZON_SES_FEEDBACK_TOPIC_ARN=
    ```

    And then §9, step 6, and the trial in step 9.
21. **Switch on what a client is to meet:** Settings → Preferences → Modules: Client portal, and Invoicing, Contracts and Reports as you need them; each asks for a code from your phone. The company's details in Settings → Invoicing before the first invoice. And look through "What starts by itself", below: switch off first what you do not want.
22. **Be your own first client.** A client of your own invention, with a third address of yours as its contact (`you+test@…`, never the console's, which is to belong to no workspace). Invite it, open the mail in a private window, and walk through the portal: what you shared is there, and nothing else is. Then archive that client.

**A colleague comes in**, in either part: first read the staff notice in Settings → Time tracking, which they have to read before they can track time. Its first version is there by itself; publish one of your own if something in it is not true for you. And while Amazon still has you in its sandbox, verify their address there as you did your own (§9, step 2 (a)), or no mail of Fortleva's reaches them, the invitation neither.

### What starts by itself

The first four begin only when you switch on what they belong to: Client portal (the first two), Reports, Invoicing (step 9 leaves them off).

- **A mail to your clients' people the same day**, about half an hour after you have answered them, asked them for something or shared something, one for all of it, and only between 07:00 and 21:00: ON by default (Settings → Preferences). Switching on a client's portal sends one too, about what you put there in the last day.
- **The weekly summary to your clients' people**, Monday morning: ON by default (Settings → Preferences).
- **A monthly report drafted for each client on the 1st**: ON by default, PRIVATE until you publish it (Settings → Preferences).
- **Renewal invoice drafts** 14 days before a recurring agreement renews.
- **Reminders** before a contract or a registered asset ends.
- **A mail to you** when a part of the hourly work has failed, or found something that needs you, more than once within a day, and every day for as long as it lasts (§8); and on a Monday, when the last backup is too long ago (§4).
- **The getting-started list** on Home until every step is done (Hide, or Settings → Preferences).
- Housekeeping that DELETES: logins 30 days in the bin, inbox items a year after archiving, uploads abandoned for a day.

### Afterwards

- Keep trying changes with `pnpm dev` against the **development** database. How a change goes live: §12.
- **The website speed charts:** `CRUX_TRANSPORT=live` and `CRUX_API_KEY=…` in the note and in Vercel, Redeploy, Promote. In Google's console hold the key to the **Chrome UX Report API** and to no address: Vercel's change, and a key tied to one stops working.
- The console's own registered domain, a website on `fortleva.se`, and the rest of PLAN Phase 7 wait until you decide to sell.

## 12. Releasing a change to production *(added 2026-10-15, slice 122's review)*

Every push to `main` builds a production deployment on Vercel, and nothing serves it until it is promoted (§11 step 7). The routine:

1. **CI is green** on the newest commit of `main` (GitHub → Actions). If it is not, wait.
2. **The database first, every time**, also when the newest change has no migration: one from a version you never promoted may be waiting. In a window begun as §11's rule says, one line at a time:

   ```powershell
   git pull
   git log -1 --oneline               # the commit you saw green? If it is a later one, wait for its CI too
   pnpm install
   pnpm exec prisma generate
   $env:DIRECT_URL = '<PRODUCTION DIRECT_URL>'
   pnpm exec prisma migrate status    # it names production's database, and what that does not have yet
   pnpm exec prisma migrate deploy    # changes nothing when there is nothing to do
   ```

   Never while a backup is being made (§4): the change would wait for it, and everybody who works in Fortleva for the change. **If one of them ends in an error, promote nothing**: what runs goes on as it was. Give Claude the migration's name and the error, never the address.
3. **In the same window, every time: `pnpm exec prisma db seed`.** It does nothing when there is nothing new. When there is a new permission code (`TEMPLATE_VERSION` was raised), that code is refused to everyone until this has run.
4. **Promote** the deployment of the commit you have just pulled: `git log -1 --oneline` names it in that window, and Vercel → Deployments names each one's. Not simply the newest: what was pushed since may need changes the database does not have yet. A changed environment variable reaches nothing until a deployment is BUILT with it. **So wherever these papers say "Redeploy, Promote", take the version you promoted last**, its menu → Redeploy, then Promote what comes of it.
5. **If the release closes a security hole:** Deployments → that deployment's menu → **Skew Protection Threshold** → Set. The versions before it otherwise go on answering whoever names them, for as long as Skew Protection's maximum age (§11 step 5).
6. **The first time a push is NOT promoted**, check Vercel → Logs for `/api/jobs/outbox`: its calls must still come from the PROMOTED deployment (Vercel Cron calls the current production deployment; this confirms it once).

Migrations are written additive-first (a new column or table before the code that needs it), so the deployment still serving keeps working between steps 2 and 4.

**To go back:** Vercel → Deployments → the version you had promoted before this one → its menu → **Instant Rollback** → Continue → Confirm Rollback. (Promote is refused for a version that was promoted once.) It comes back with the settings of its own day. Was a password or a key changed since it was built, those are dead: then its menu → **Redeploy** instead, and Promote what comes of it. **After a rollback, look at "Auto-assign Custom Production Domains" (§11 step 7) as soon as you have promoted something again:** Vercel's papers say that this switches it on, and then the next push would go live by itself, before its database changes. It must be OFF. Vercel keeps a version for 30 days, and the last twenty however old they are. A migration is never reversed by hand (AGENTS.md). *(2026-12-25, slice 140:)* **once a corrected copy has been paid with its original's payment, go FORWARD, not back to a build from before slice 140**: that build can neither make a cash-method bookkeeping file with such a payment in it nor mark the copy unpaid. The database refuses both, so neither is booked wrong, but that workspace's file stands still until a newer build serves. And that build has the old fault back: a corrected copy marked as paid in it is booked as new money, the client's one payment twice.

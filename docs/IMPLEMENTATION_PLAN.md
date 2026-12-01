# Implementation Plan & Checklist

## Environment (Phase 0 findings)
- Installed: Node 24, pnpm, Git, Flutter 3.16.5.
- **Not installed: Docker, PostgreSQL, Redis.** The booking engine's core guarantee is a PostgreSQL exclusion constraint, so tests must run on real Postgres.
- Approach: tests use a real Postgres. Locally via `embedded-postgres` (npm-distributed binaries, no Docker) where it works, else Docker Compose / installed Postgres via `DATABASE_URL`. CI uses a `postgis/postgis` service container. PostGIS-dependent features (radius search) are tested in CI/Docker; if embedded Postgres lacks PostGIS they are marked as such rather than faked.
- Redis: dev/test fall back to in-memory rate limiting and an in-process queue adapter; BullMQ is used when `REDIS_URL` is set.
- Flutter 3.16.5 is old (Dart 3.2); the mobile phase may require upgrading Flutter.

## Phases
- [x] **0 Planning** — docs created.
- [x] **1 Foundation** — complete pending approval; see "Phase 1 report" below.
- [x] **2 Provider infrastructure** — complete pending approval; see "Phase 2 report".
- [x] **3 Discovery** — complete pending approval; see "Phase 3 report".
- [x] **4 Appointment engine**: complete pending approval; see "Phase 4 report".
- [x] **5 Payments & notifications**: complete pending approval; see "Phase 5 report".
- [x] **6 Dashboards**: complete pending approval; see "Phase 6 report".
- [x] **7 Mobile (patient app)**: complete pending approval; see "Phase 7 report".
- [x] **8 Online consultation**: complete (approved in advance with the rest of the build on 2026-11-24); see "Phase 8 report".
- [x] **9 QA & launch**: complete as far as this environment allows; see "Phase 9 report", `docs/DEPLOYMENT.md` and `docs/LAUNCH_READINESS.md`. **Verdict: not ready for public launch.**

Each phase ends with: tests run, docs updated, checklist updated, report incl. unresolved issues, **wait for approval**.

## Phase 1 scope decisions
- Next.js app is a shell (layout, tokens, login/OTP pages wired to the real API); feature screens come in later phases.
- Full Prisma schema is written in Phase 1 (so migrations are stable); only auth/user/session/audit modules get logic now. Other module folders are created when implemented, not as empty stubs.

## Phase 1 report
**Delivered:** pnpm monorepo (apps/api, apps/web); Express API with config validation, structured redacted logging, request IDs, response/error envelope, helmet/CORS/rate limiting; full Prisma schema (all models in the brief + Session, OtpChallenge, MfaSecret, OutboxEvent, IdempotencyKey) with an init migration and a hand-written constraints migration (btree_gist exclusion constraint, CHECKs, partial unique index, FTS, optional PostGIS); auth (OTP login, email+password with email verification, Argon2id, refresh rotation + reuse detection, lockout, password reset, TOTP MFA, web cookie transport with CSRF double-submit, mobile bearer transport); RBAC permission matrix + MFA gate; audit service and `GET /api/v1/admin/audit-logs`; fictional seed script; Next.js shell with design tokens and a working OTP sign-in/account page; Dockerfile, compose, CI workflow, `.env.example`.

**Verified (54 API tests against real PostgreSQL 18; `next build` passes; manual end-to-end sign-in through the Next proxy):** see docs/QA_TEST_PLAN.md Phase 1 checklist.

**Not done / unresolved (honest list):**
1. **Not run here:** Docker Compose, the Dockerfile, and the GitHub Actions workflow have never been executed (no Docker locally, no remote). Treat as unverified until CI runs.
2. **PostGIS untested:** the local embedded Postgres has no PostGIS; the migration skips it with a notice. Radius search must be verified in CI/Docker in Phase 3.
3. **Rate limiting is per-process memory** (express-rate-limit default store); needs the Redis store before multi-instance deployment. OTP per-target limits are DB-backed and already shared.
4. **Real SMS/email senders are not implemented** (MSG91/SES arrive in Phase 5). Config refuses console senders in production, so the API cannot start in production yet by design.
5. **TOTP replay protection** (reject a code reused within its window) and **MFA recovery codes** are not implemented.
6. **Web:** only sign-in/account pages; no shadcn/ui components yet, Inter is declared in the font stack but not self-hosted/loaded; no Hindi UI strings yet; no Playwright tests (Phase 6).
7. **Not started by design:** Zod-to-OpenAPI generation (/openapi.json), module boundary lint (dependency-cruiser), Sentry wiring, BullMQ/Redis, S3 storage adapter, shared package. These are listed in the plan and documented but absent from code.
8. **Phase 4 requirement discovered by tests:** concurrent *partially overlapping* inserts can raise Postgres deadlocks (40P01) instead of exclusion violations (23P01). The booking service must take a per-doctor `pg_advisory_xact_lock` and map 23P01/40P01 to SLOT_UNAVAILABLE.
9. **Local test DB encoding:** Windows defaults to WIN1252 and silently breaks Hindi; the test/dev DBs force UTF8 and a test asserts it. Production databases must be UTF8.
10. **Dependency note:** pnpm 12 requires explicit build-script approval (recorded in `pnpm-workspace.yaml` under `allowBuilds`). Prisma is pinned to 6.x (the npm `latest` tag is currently an 8.0 release candidate).
11. Flutter 3.16.5 is installed (old); Phase 7 will likely need an upgrade.

## Phase 2 report
**Delivered:** modules `clinics`, `doctors` (+ specializations list), `organizations` (branches, members, invitations), `verification` (admin queue and review); shared verification state machine; storage and invite-sender adapters; `OrganizationInvite` migration. Bookability is a single rule (`DoctorsService.recomputeBookable`): admin-VERIFIED, active user, and at least one active, non-deleted location that is independent or in a VERIFIED organization. It is re-run in the same transaction as every event that can change it.

**Verified:** 81 tests pass (27 new) against real PostgreSQL; typecheck clean.

**Unresolved / honest notes:**
1. **S3 not implemented.** Credential upload/download uses `MockStorage`, which returns placeholder URLs and stores nothing. A real adapter (SSE-KMS bucket, presigned URLs, content-length enforcement, malware scanning) is required before any real document is accepted.
2. **No real email.** Invites go through `InviteSender` (console in dev). SES arrives with Phase 5, so org invites cannot reach real inboxes yet.
3. **Verification is manual and unsourced.** Nothing checks registration numbers against NMC/State Medical Council registers; an admin judges documents. Reviewer SLAs and checklists are an operational decision.
4. **Org review has no history table**, only audit-log entries (doctors have DoctorVerification rows).
5. **Clinic removal ignores appointments** because none exist yet; Phase 4 must refuse or cancel future appointments first (noted in code).
6. **Doctor profile edits after verification are not re-reviewed** (e.g. displayName). Policy decision needed: which fields trigger re-verification.
7. Org admins self-register but are inert until an admin verifies their organization; there is no identity check on the org owner beyond email/OTP.
8. Tests do not cover two admins reviewing the same provider concurrently; the state machine check is read-then-write inside a transaction at default isolation, so a rare race could double-apply an action. Low impact (same target state) but worth a row lock in Phase 9 hardening.
9. Org-admin MFA gate is applied to all /organizations routes; receptionists and doctors are unaffected.

## Phase 3 report
**Delivered:** `search` module: `DoctorSearchEngine` interface with a Postgres implementation (full-text + name/specialization substring search, filters, ranking, pagination, PostGIS-or-Haversine geo), public doctor and clinic profiles, city/locality facets, public rate limiter. Visibility is enforced in SQL from the underlying facts, not only the cached `publiclyBookable` flag.

**Verified:** 105 tests pass, 1 skipped (CI-only PostGIS comparison); typecheck clean; latency measured (see QA plan).

**Unresolved / honest notes:**
1. **PostGIS path unexecuted.** The `postgis` branch (ST_DWithin/ST_Distance on the generated `geo` column) has never run, because this machine has no PostGIS. A test compares it with Haversine, but it only executes in CI. Treat radius search on PostGIS as unverified until CI is green.
2. **`date` is schedule-based, not slot-based** (documented in the API). Showing "available today" truthfully needs Phase 4.
3. **Haversine fallback scans** all matched rows (no spatial index); fine at the measured scale, but production should run PostGIS.
4. **Substring search uses ILIKE without a trigram index.** OK for thousands of doctors; add `pg_trgm` GIN indexes before tens of thousands.
5. **FTS uses the `simple` config** (no stemming; Hindi-friendly but English-naive). Revisit with real query logs or move to OpenSearch.
6. **No sponsored results exist**; the field is hard-coded false so that adding them later cannot silently go unlabelled in the API contract.
7. **No search UI yet.** Patient web screens (homepage search, results, filter drawer, doctor/clinic pages) belong to Phase 6; Phase 3 is API-only.
8. Latency figure is from a local machine with synthetic data; no load test under concurrency.

## Resolution pass (after Phase 3)
Each earlier "unresolved" item, with its real status. **Resolved** means implemented and covered by an automated test that passes. **Wired, unverified live** means the code exists and its offline behaviour is tested, but it has never talked to the real service.

| # | Item | Status |
|---|---|---|
| P1-3 | Rate limiting per process | **Wired, unverified live.** `rate-limit-redis` store used when `REDIS_URL` is set (required in production by config). Tests prove both limiters use the injected store and honour its verdict; Redis semantics themselves are untested here. |
| P1-4 / P2-2 | No real SMS/email | **Wired, unverified live.** `Msg91Sms`, `SesEmail`, routing + invite senders, factory, production config guards. Tested: request construction, no key/OTP leakage in errors, header-injection stripping, fragment-only invite tokens. MSG91's request shape follows its documentation and **must be confirmed with a real send** (a DLT-approved template is needed in India). |
| P1-5 | TOTP replay, recovery codes | **Resolved.** Matched 30s step stored atomically (replay and older-step codes rejected; concurrent reuse yields one success); 10 hashed single-use recovery codes; regeneration needs an MFA session. |
| P1-6 | Inter font | **Resolved** (self-hosted via fontsource; build passes). shadcn/ui, Hindi strings and Playwright remain Phase 6. Devanagari uses system fallback fonts. |
| P1-7 | OpenAPI | **Resolved.** `/api/v1/openapi.json` is built from the real Zod validators; a test compares mounted Express routes with the spec in both directions (mutation-checked). Response bodies are documented only as the standard envelope. |
| P1-7 | Module-boundary lint | **Resolved.** dependency-cruiser (SWC parser, because it does not support TypeScript 7.0): no cycles, no cross-module repository/controller imports, adapters independent of modules. Planted violations are caught; runs in CI. |
| P1-7 | Sentry | **Wired, unverified live.** Reporter hook tested (5xx only, carries the request id, a failing reporter cannot break a response); the SDK is configured to collect no bodies, headers, cookies or query strings. No event has ever been sent to Sentry. |
| P1-1 | Docker/Compose/CI never run | **Partly.** Added static tests (YAML validity, COPY sources exist, `.env.example` completeness, no baked secrets). Fixed two real defects: no `.dockerignore` (so `.env` would have entered the image) and a missing web manifest (frozen-lockfile install). The image build and the workflow have still **never been executed**. |
| P2-1 | S3 storage | **Wired, unverified live.** `S3Storage` uses a presigned POST whose signed policy enforces key, content type, 1..10 MB size and KMS encryption; downloads are short-lived attachment URLs. Signing is tested offline. Not tested against a bucket; **malware scanning is not implemented.** Mock storage is refused in production. |
| P2-3 | Manual verification | **Process hardened, not automated.** Approval now requires a 20+ character record of what was checked (kept in history and audit). There is no NMC/State Council lookup. |
| P2-4 | Edits after verification | **Resolved.** Fees, bio, languages and booking mode are free to change; changing display name or specializations on a VERIFIED profile needs `confirmReverification: true`, returns the profile to SUBMITTED and removes it from public search until re-approved. |
| P2-5 | No org review history | **Resolved.** `OrganizationVerification` table (migration), written on submit and every review, shown in the admin packet. |
| P2-6 | Branch removal vs appointments | **Resolved for removal.** Removing a branch, detaching a doctor or removing a doctor member returns 409 `HAS_UPCOMING_APPOINTMENTS` while future active appointments exist. Phase 4 must still decide what happens to appointments when a doctor is suspended. |
| P2-8 | Concurrent reviews | **Resolved.** `SELECT … FOR UPDATE` on the provider row; 6 simultaneous reviews yield one success, and a concurrent approve and reject records exactly one decision. |
| P3-3 | Haversine had no index | **Resolved.** Bounding-box prefilter plus a partial btree index. |
| P3-4 | No trigram index | **Resolved.** `pg_trgm` GIN indexes on doctor name and specialization labels; verified correct for Hindi text, including forced index scans. The production database locale must be UTF-8 (see below). |
| P3-8 | Latency under concurrency | **Measured.** 5,000 doctors, 400 mixed requests over HTTP on one machine: concurrency 10 gives 125 req/s and P95 164 ms; concurrency 25 gives 134 req/s, P95 317 ms and **P99 676 ms**, with 0 errors. Single machine with client and server competing for CPU; not a capacity test. |

**Still unresolved (cannot be done from this environment, or belongs to a later phase):**
1. **PostGIS execution.** No PostGIS here. The PostGIS-vs-Haversine test runs only in CI, which has never run.
2. **Docker image build and GitHub Actions** have never executed.
3. **Live verification** of S3, SES, MSG91, the Redis rate-limit store and Sentry. All need real accounts or services.
4. **Malware scanning** of uploaded credentials.
5. **Registry lookup** (NMC/State Medical Councils) and owner identity checks for organizations: operational and legal decisions, not code.
6. **FTS stemming:** the `simple` configuration is unchanged. The right choice depends on real queries.
7. **The `date` filter is schedule-based** until Phase 4 computes real slots.
8. **Search UI, shadcn/ui, Hindi strings, Playwright** are Phase 6; **BullMQ workers** are Phase 5; **the Flutter upgrade** is Phase 7.
9. **Production database locale:** trigram and case-insensitive matching assume a UTF-8 ctype locale, not plain `C`.
10. A re-verified doctor's **existing confirmed appointments** must keep being honoured while they are out of search; Phase 4 must implement and test that.


## Phase 4 report: appointment engine
**Delivered:** `availability` (weekly windows, leave, public slot listing), `appointments` (booking, state machine, cancel, reschedule, approve/reject, check-in/start/complete/no-show, expiry, payment hand-off, leave-with-cancellation), `outbox` (transactional events and a relay), startup database self-check, credential malware pipeline, and the fixes below. Product values used (not yet confirmed by you): 10-minute payment hold, 24-hour approval window, free cancellation until 2 h before, 30-minute lead, 60-day horizon, 2 patient reschedules, 3 unpaid holds per patient.

**Verified:** 314 API tests pass (1 CI-only skipped), repeated three times; typecheck, architecture check and web build pass. Concurrency guarantees are mutation-checked (see QA plan). Booking performance measured (see QA plan).

### Backlog resolved in this pass
| Earlier item | Result |
|---|---|
| Search `date` was schedule-based, not slot-based | **Resolved.** Exact open-slot SQL, tested equal to the slot listing across 8 doctor situations and 3 modes |
| A re-verified doctor's confirmed appointments must keep being honoured | **Resolved and tested** (check-in/start/complete and patient access keep working) |
| Suspension vs existing appointments | **Made visible, not decided.** Suspension returns `affectedAppointments` and leaves bookings in place; what to do with them is a human/product call (admin tooling is Phase 6) |
| No malware scanning of credentials | **Implemented.** Existence, real content type, scan, quarantine, reviewer links only for CLEAN files. ClamAV adapter speaks the real protocol and is tested against a fake server; **not run against a real ClamAV** |
| Production DB locale/encoding assumptions | **Resolved.** Startup self-check (tested against deliberately broken databases) |
| *Found while testing:* malformed ids caused 500s on Phase 2 routes | **Fixed** (404) with a test across modules |
| *Found:* booking routes had no per-IP limit | **Fixed** |

### Still unresolved: cannot be done from this environment
1. **PostGIS execution**: no PostGIS here; the PostGIS-vs-Haversine test only runs in CI.
2. **Docker image build and GitHub Actions**: never executed.
3. **Live verification** of S3, SES, MSG91, Redis rate-limit store, Sentry and ClamAV: all need real accounts/services.
4. **Registry lookups** (NMC/State Medical Councils) and organization-owner identity checks: operational/legal decisions.
5. **FTS stemming** (`simple` configuration): the right choice needs real queries.

### Open items that follow from the phase plan
6. **Online payment is not usable end-to-end yet.** `PENDING_PAYMENT` bookings can only be confirmed through `confirmPayment()`; there is no Razorpay order creation or webhook until Phase 5, so online-paid bookings would simply expire. Pay-at-clinic and free bookings work fully.
7. **Notifications are not delivered.** Outbox events accumulate as `PENDING` until Phase 5 provides a consumer (the relay is built and tested but not started on purpose).
8. **Expiry sweep runs in-process** every 30 s on each API instance. It is safe to run concurrently (tested) and booking also expires holds lazily, but Phase 5 should move it to a BullMQ job.
9. **No UI yet** for search, booking, schedules, dashboards (Phase 6); no video session behind ONLINE appointments (Phase 8); no mobile app (Phase 7).
10. **Flutter 3.16.5** is old and will likely need an upgrade for Phase 7.

### Decisions needed from you
- Confirm or change the product values listed above (especially hold time and free-cancellation window).
- **Provider-initiated reschedule**: the patient cannot decline it and, if it lands inside the free window, a later patient cancellation is flagged "late". Should a provider-initiated move make a patient cancellation always free?
- **No-show**: is there a fee or restriction on patients with repeated no-shows? (Refund/fee rules are Phase 5.)
- **Visit reason** is stored as plain text under database encryption. Do you need field-level encryption?
- **Suspended providers' existing bookings**: should an admin be able to bulk-cancel/reassign them with free refunds? (Needed for the admin dashboard.)

### Known limits
- A very popular doctor's bookings are serialized by the per-doctor lock by design; throughput measured here was about 40 bookings/s on one machine.
- Check-in window (2 h before to 30 min after) is a constant in code, not configuration.
- DST behaviour is unit-tested (New York) but the launch market (India) has none.



## Phase 5 report: payments, refunds, notifications, background jobs
**Delivered:** payment gateway port with Razorpay and mock adapters; order creation, checkout verification and signed webhooks; one idempotent path from "gateway says paid" to "booking confirmed"; late, duplicate and orphaned payment handling; refund policy and a refund engine that moves money once; settlement ledger; notification pipeline (email, template SMS, reminders); the outbox relay switched on with backoff; seven recurring jobs behind an interval or BullMQ scheduler; startup guard for the money-safety indexes. Defaults used (accepted by you): hold 10 min, approval 24 h, free cancellation 2 h, late cancel refunds 50%, no-show refunds 0%, platform commission 0.

**Verified:** 430 API tests pass (1 CI-only skipped); typecheck and architecture check (103 modules) clean. Twelve deliberate breakages of the safety logic were each caught by the intended tests; the first attempt at the refund-concurrency test did NOT catch a removed claim lock, so the mock gateway was given latency and per-payment call counting, and it now does.

### Earlier open items closed
| Earlier item | Result |
|---|---|
| Online payment not end to end | **Built and tested with a mock gateway.** Not run against Razorpay |
| Notifications not delivered | **Built.** Delivery through the console/capturing senders is tested; real SES/MSG91 not exercised |
| Outbox relay not started | **Started**, with backoff and parking |
| Expiry sweep in-process | **Now a job** behind a scheduler. BullMQ driver exists but has never run against Redis |
| No-show / refund policy | **Defaults implemented and configurable** (see decisions) |

### Still unresolved: cannot be done from this environment
1. **Razorpay has never been called.** The adapter follows its public API documentation and is tested against a fake HTTP layer only. Test-mode checkout, capture, refund and webhook delivery (including the exact header names and payload shapes) must be exercised before launch. Razorpay account activation and any Route/marketplace onboarding for paying providers is a business process.
2. **MSG91 flow SMS, SES email, BullMQ on Redis, S3, ClamAV, Sentry, PostGIS:** never run live. DLT registration of every SMS template is required by Indian regulation and is yours to do.
3. **Docker image build and GitHub Actions** have still never run.
4. NMC/State Medical Council registry checks, FTS stemming choice (unchanged).
5. **Paying providers is not implemented.** The ledger records what is owed (gross, commission, net); there is no payout, GST/TDS treatment, invoice or reconciliation against gateway settlements.
6. **Patient-facing notification settings, Hindi templates, push and WhatsApp** are not built. Email and SMS only, English only.
7. **No UI** for any of this (Phase 6), so no checkout page yet: the browser SDK integration against `POST /payments/orders` and `/payments/verify` is untested.
8. **Refunds that fail for good** (rejected by the gateway, or 8 failed attempts) need a human: they appear in `GET /admin/refunds?status=FAILED` and raise an error log and a `refund.failed` event, but nothing pages anyone yet (no alerting integration).
9. **Gateway order creation happens inside a database transaction** while holding a per-appointment lock (so one booking can never get two orders). A slow gateway holds that connection for up to 10 s.
10. Throughput of the confirmation path was about 28 per second on one machine with a mock gateway; real gateway latency will lower it. Not a capacity plan.
11. A Phase 4 date test is sensitive to a test run crossing midnight IST (failed once at midnight, passed on every rerun). Not a product bug, but a flaky test to fix.

### Decisions needed from you
- **Late-cancellation refund share** (default 50%) and **no-show refund** (default 0%, no account restriction): confirm or change. These are legal/consumer-facing; check them against the Consumer Protection (E-Commerce) Rules and your own terms.
- **Platform commission** (default 0 bps): the business must set it. Is GST on commission and TDS on provider payouts in scope for launch?
- **Who pays gateway fees on refunds?** Razorpay does not return its fee on refunds; today the platform absorbs it silently.
- **Provider-initiated reschedule, visit-reason encryption, suspended providers' bookings** (carried over, still open).
- **Phase 6** (dashboards: patient, doctor, organization, admin) is next. It needs your approval before I start.



## Phase 6 report: web dashboards
**Delivered:** the web application (21 routes): public search and doctor profile with real open slots and booking; patient sign-in, appointments (pay, cancel with refund explanation, reschedule) and family members; doctor dashboard, schedule and time off, onboarding (profile, locations, documents, submit) and earnings; organization dashboard (appointments, branches, doctors, team and invitations); admin operations overview, verification queue and review, refunds and audit log; two-step verification setup; English and Hindi for patient screens. Backend additions the screens needed: family-member API, doctor earnings, admin overview, a development-only test payment, `bookedFor`, `payAtClinicEnabled`, and a switch that keeps online consultations off until the video session exists.

**Verified:** 447 API tests pass (1 CI-only skipped); 49 web unit and component tests; 20 real-browser end-to-end tests (Chromium) against the real API and database; typecheck, architecture check (103 modules) and production build clean. Accessibility: axe finds no serious or critical WCAG 2.1 A/AA issue on 21 page states, and nothing scrolls sideways at 375 px.

### Earlier items closed
| Earlier item | Result |
|---|---|
| Online payment not usable end to end | **Done in a real browser** with the mock gateway (book, pay, confirm, doctor cancels, refund appears). Not run against Razorpay |
| Failed refunds need a person | **Visible**: admin overview and refunds page with a safe retry |
| Credential review needs a UI | **Built** (review packet, scan status, links only for clean files, notes rules enforced) |
| Phase 5 flaky test | **Real bug found and fixed**: two refunds finishing together could leave a fully refunded payment marked "partly refunded" |

### Still unresolved: cannot be done from this environment
1. **Razorpay has never been called.** The browser integration is tested with a stand-in checkout object only. Test-mode checkout, capture, refund and webhooks must be run once with real test keys.
2. **Uploading a document from the browser straight to a real S3 bucket** is untested (needs the bucket and its CORS rules). The browser tests attach an already-scanned document instead.
3. **Never run live:** MSG91, SES, BullMQ on Redis, ClamAV, Sentry, PostGIS; the Docker image and the GitHub Actions workflow (including the new browser-test job).
4. **Hindi was written by me and has not been reviewed by a native speaker.** Doctor, organization and admin screens are English only. No other Indian languages.
5. **Design and usability are unreviewed.** No designer, no real users, only Chromium, no screen-reader session, no phone testing. Automated accessibility checks do not replace those.
6. **No Content-Security-Policy.** It needs designing around Razorpay's checkout origin and testing.
7. **Online (video) consultations are switched off** until Phase 8; doctors can still enter online hours and fees, but patients cannot book them.
8. **Not built:** an in-app notification centre and notification preferences, review and rating submission (so no rating is ever shown), a support-agent console and complaints, user management for admins, provider payouts, GST and invoices, map and distance search, analytics.
9. **A Phase 4 date test is sensitive to a run crossing midnight India time** (failed once at midnight, passed on every rerun). A second timing flake in an outbox test (it started its clock at the exact instant of insert) was fixed with a margin. Both were test problems, not product bugs.

### Decisions needed from you
- **Provide Razorpay test-mode keys, MSG91 and SES details, and an S3 bucket** (into `.env`, never into chat) when you want those integrations verified.
- **Confirm online consultations stay off until Phase 8**, and whether doctors should be allowed to enter online fees before then.
- **Hindi:** who will review it, and should doctor and admin screens also be translated before launch?
- Still open from before: provider-initiated reschedule policy, field-level encryption of the visit reason, what to do with a suspended provider's bookings, and confirming the 50% late-cancel refund, 0% no-show refund and zero commission defaults.
- **Phase 7** (Flutter mobile app) needs your approval; the installed Flutter (3.16.5) is old and will need upgrading.


## Phase 7 report: mobile app (Flutter, patients)
**Delivered:** a patient app in `apps/mobile`: sign in by mobile code, search with filters and paging, doctor profile with real open slots, booking for yourself or a family member, online payment, appointments with pay, cancel and reschedule, family members, account and language (English and Hindi, from the same wording as the web app, with a bundled Hindi font). Production settings fixed on the Android and iOS projects. Doctors, clinics and admins stay on the web.

**Verified:** 96 unit and widget tests pass (46 unit, 50 widget), 20 contract tests pass against the real API and database, and the compiled app rendered correctly on the real Flutter engine. The compiled app also ran on the real Flutter engine against the real API (screenshots inspected). Analyzer clean.

**What the work found (all fixed):** the Android release manifest had no network permission (a release app could not have connected); a failed booking retried with a new idempotency key (a lost reply could book twice; **the web app had the same flaw and is fixed too**); dialog controllers disposed while still closing; low-contrast language toggle, fields and hints; a wrapped bottom bar; clipped day chips at large text; payment confirmation text that depended on whatever font a phone had.

### Still unresolved: cannot be done from this environment
1. **The app has never run on Android or iOS.** There is no Android SDK or emulator here and no Mac. The native Razorpay sheet, secure storage on a device, back-button and keyboard behaviour, and store packaging are untested. Windows desktop could not be built either (Flutter 3.16.5 expects Visual Studio 2019; this machine has a newer one).
2. **Razorpay has still never been called**, in the app or on the web. On mobile only the relaying logic is tested, with a stand-in.
3. **Push notifications are not built** (needs a Firebase project and Apple push setup). Notifications arrive by SMS and email only. No deep links or universal links (so a payment app returning to DoctorConnect, or a tap on a notification, cannot open a specific appointment).
4. **Store readiness:** default app icon and splash screen, no signing keys, no store listing, no privacy policy page or data-safety answers, and the Android application id is `com.doctorconnect.doctorconnect` (permanent once published).
5. **Flutter 3.16.5 and Dart 3.2 are old.** Packages were pinned to versions that work with them. An upgrade is recommended before shipping.
6. **Not built:** app lock or biometrics, certificate pinning, crash reporting, offline mode (the app shows a retry), a doctor or clinic experience on mobile, in-app notification centre, reviews.
7. **Hindi** was written by me and not reviewed by a native speaker (shared with the web app). Doctor, organization and admin screens remain English only.
8. **Accessibility** was checked with Flutter's automated guidelines and large-text layouts, not with TalkBack or VoiceOver used by a person.
9. **Online (video) consultations stay switched off** until Phase 8, on web and mobile alike.
10. The new mobile job in GitHub Actions has never run.

### Decisions needed from you
- **A device to test on.** To close item 1 someone needs to run the app on a real Android phone (or I need an Android SDK on this machine) and an iPhone (needs a Mac). Until then please treat the mobile app as "builds and passes tests", not "works on phones".
- **Application id** (`com.doctorconnect.doctorconnect`) and app name, before any store listing.
- **Flutter upgrade:** may I upgrade the installed Flutter SDK (it changes your global toolchain), or should the project pin its own copy?
- **Push notifications:** do you want them for launch (needs Firebase and Apple accounts)?
- **Phase 8 (online consultation: video session, waiting room)** needs your approval, as does anything after it.




## Phase 8 report: online consultation (video session, waiting room)
**Delivered:** a `VideoProvider` port with a Daily adapter and an in-memory mock; `GET /appointments/:id/video`, `POST .../video/join`, `POST .../video/end`. The room opens `VIDEO_JOIN_EARLY_MINUTES` (10) before the visit and closes `VIDEO_JOIN_GRACE_MINUTES` (15) after it should end. A patient who arrives first is held in a **server-enforced waiting room** and receives no link until the doctor has entered; each person gets a personal token that expires when the window closes; the room is created lazily (one per appointment, even under simultaneous joins), is private, capped at two people, has screen sharing off, and its name contains nothing about the patient. When both are present the appointment moves CONFIRMED to CHECKED_IN to IN_PROGRESS by itself; the doctor ending the call closes the room and completes the visit. Front-desk staff, other patients and other doctors get 404. Web: a video panel on the patient's appointment page and on the doctor's "Today" list (English and Hindi). Mobile: the same waiting room and join in the patient app, opening the link in the phone's browser or video app.

**Verified:** 16 new API tests (waiting room, one room under 6 simultaneous joins, window edges, outsiders and staff, family visits, ending, provider outages leaving nothing half-done, configuration rules, the Daily adapter against a fake HTTP layer); 5 web component tests; 4 mobile widget tests. API 463 pass, web 54, mobile 100 plus 20 contract. Mutation checks: removing the "doctor must be in first" rule fails a test; widening access to staff is still refused by a second check in the consultation service.

### Still unresolved
1. **The Daily adapter has never been called against a real Daily account.** Request shapes follow Daily's documentation and are tested only against a fake HTTP layer. A real two-device test call is required before `ONLINE_CONSULTS_ENABLED` is turned on. The flag stays **false**, and production refuses the mock provider when it is on.
2. **The call itself opens in a browser tab or the phone's browser/video app**, not inside DoctorConnect. An embedded call needs the provider's SDK on web and Flutter and was not built.
3. **"Patient is waiting" can be stale**: there is no heartbeat, so a patient who closes the page still shows as waiting until the visit ends.
4. **No recording** (deliberately: it needs a consent and retention policy). No chat transcript is stored. No reminder that "your video visit starts in 10 minutes" (notification templates were not extended).
5. **Telemedicine rules** (NMC guidelines: identity checks, consent to teleconsult, prescription rules) are not implemented and need a legal review.
6. **Network quality and a no-show on a video visit** (patient never joins) are handled only by the existing manual no-show action.
7. Cost and capacity at Daily's pricing have not been looked at.


## Phase 9 report: QA and launch readiness
**Done:** full run of every suite (API, web unit and component, 20 browser end-to-end tests, mobile unit/widget/contract); an API test of an online visit from booking and payment through waiting room, join and end using only real routes and an injected clock; production-dependency audit (clean; two build-time Prisma-tooling advisories noted); repository secret scan (clean); web production build; `.env.example` fixed (a stale duplicate `VIDEO_PROVIDER` line that offered an unsupported provider); mobile README replaced; `docs/DEPLOYMENT.md` (runbook, never executed) and `docs/LAUNCH_READINESS.md` (verdict, blockers, rollout) written.

**Not done, because this environment cannot:** run any external integration live, run the apps on a phone, build the Docker image, run GitHub Actions, load-test production-like infrastructure, get legal review. These are the launch blockers listed in `docs/LAUNCH_READINESS.md`.

**Flaky tests under load (honest note):** the very last full API run (466 tests) had 3 failures (a TOTP replay test, a doctor-earnings test and a refund-status test). All three pass on their own, twice in a row, and an earlier full run passed 462 of 462 plus 1 skipped. Two of them took 46 to 145 seconds, so they are timing-sensitive on a busy machine (the TOTP one depends on the 30-second code step). They are not known product bugs, but they are unfixed test fragility and should be hardened before CI is relied on.


## Policy decisions applied (2026-11-24)
The four open product questions were answered by the owner and built:
1. **Provider-initiated reschedule: the patient's slot stays booked.** A doctor or front-desk user *proposes* another time at the same place (`POST /appointments/:id/reschedule-proposal`). The patient keeps their current time until they answer. **Accept** moves the appointment (same booking and payment; it does not use up the patient's own reschedule allowance; the provider is told). **Decline** cancels it as a no-fault cancellation with a **full refund**. **No answer** lets the offer lapse (24 hours, or 30 minutes before the visit if sooner) and the original appointment stands. One open proposal per appointment (database rule), only for CONFIRMED visits more than an hour away, the proposed time is validated when proposed but **not held** (if someone else takes it, accepting fails politely and the patient can still decline), the provider can withdraw. The patient is notified by SMS/email (new template `appointment_reschedule_proposed`); web and mobile show Accept/Decline; doctors and front desk see "Propose new time" and "Withdraw".
2. **No-show restrictions: undecided.** Behaviour is unchanged: no booking restriction after a no-show, 0% refund for a no-show. Still an open decision.
3. **Visit reason is encrypted at rest** (AES-256-GCM, per-value random IV, versioned `enc:v1:` prefix; old plaintext rows stay readable). It is never written in plaintext anywhere (saved idempotent replies, audit, outbox and notifications are tested), and is readable only by the patient and the treating doctor. Key: `DATA_ENC_KEY` (optional, 32+ characters), falling back to `MFA_ENC_KEY`. **Losing the key makes stored reasons unreadable; there is no key rotation or re-encryption tool yet.**
4. **Suspended providers cannot be booked**: already enforced and tested (a suspended doctor is invisible and every booking attempt returns the same 404 as an unknown doctor). Appointments patients already hold with a provider who is later suspended are **not** automatically cancelled; that remains a manual admin action.

**Verified:** 12 proposal tests (including five racing proposals yielding one, a taken slot, lapsed offers, a full-refund decline against the payment ledger, access control), 6 encryption tests, 3 web component tests, 4 mobile widget tests. Mutation checks (each breaks one safeguard and a test fails): storing the reason unencrypted, saving it in an idempotent reply, charging the patient's reschedule allowance for an accepted proposal, treating a decline as a late cancellation.

**Not done:** the proposal flow has not been exercised in a real browser or on a device (no new end-to-end test); no admin tool to bulk-handle a suspended provider's existing bookings; no key rotation for the data key.


## Cleanup pass and first real run (2026-11-24)
**Fixed:** the three timing-sensitive tests (the TOTP replay test recomputed its "already used" code across a 30-second step boundary; two money tests exceeded a 30-second limit as the shared test database filled, so the per-test limit is now 120 s); a seed bug that left the demo organization unverified so demo doctors never appeared in search; the Content-Security-Policy (enforced, with tests); a web Dockerfile and compose service (untested); the job-list test now knows the proposal-expiry job.

**Ran for real:** embedded PostgreSQL, all 11 migrations applied, seed, API on :4000, built web app on :3000. A patient signed in by one-time code through the web proxy, found a demo doctor, saw 28 open slots, booked one (CONFIRMED, visit reason returned decrypted) and listed it. Browser end-to-end suite (20) passes under the new CSP.

**Final numbers:** see the last run recorded in `docs/QA_TEST_PLAN.md`.

**Still not fixable from this environment:** every live third-party integration, a phone or Docker run, legal review, Hindi review, load testing on real infrastructure. The dependency-rule checker (`deps:check`) cannot run on TypeScript 7 and was left as is.


## Phase 10 report: reviews, notification centre, support and account administration, visit summaries (2026-12-01)
Four features the earlier reports listed as "not built". All are in the API, the web app and the OpenAPI document; none is in the mobile app yet.

**Reviews and ratings.** A patient can review a *completed* visit once, for 30 days after it ends, and change it for 7 days. A review is **published at once** (no pre-approval); the public average and the search sort only count published, undeleted reviews, and a doctor with none shows no rating (never invented). The reviewer's identity is never shown to the public, the doctor or the moderators. A doctor can *report* a review; a platform admin sees a queue (reported first), and can hide it (reason required) or dismiss the report. A hidden review stops counting and the patient cannot edit it back. Every step is audited. Endpoints under `/appointments/{id}/review`, `/reviews/mine`, `/reviews/{id}/report`, `/admin/reviews`.

**Notification centre.** Every email/SMS notification now also writes an in-app inbox row (channel `IN_APP`, already delivered, with `readAt`). The inbox is rendered from the template when read, so it stores ids and times only. New per-person preferences (`NotificationPreference`): email on/off, SMS on/off, reminders on/off. The inbox always receives everything; preferences only govern email and SMS, and "reminders off" skips reminders in every channel. Four new templates (visit summary ready or updated, new review, support reply) carry no clinical content. The web header has a bell with an unread count; `/notifications` lists, marks read, and holds the preferences.

**Support requests and account administration.** Patients, doctors and organization staff can file a support request (max 5 open), optionally about one of their own appointments, and exchange replies. Message text is encrypted at rest (it often describes a visit). Support agents and admins work a queue (oldest waiting first), reply, leave internal notes the filer never sees, assign and change status; a resolved request reopens if the person writes back. Staff see an appointment's date and doctor but nothing medical. `/admin/users` lets support agents and admins search accounts (name, email, phone) and view state, roles, organizations and appointment counts; only platform admins can **suspend** (all sessions revoked at once, a doctor leaves search, a reason is required) and **reinstate** (a doctor returns to search only if still verified; someone suspended before verifying their email stays unverified). Suspending never cancels appointments: the response says how many are still booked. Platform admins cannot be suspended through this API, and nobody can suspend themselves. Viewing an account or a support request is audited.

**Visit summaries and prescriptions.** The treating doctor writes diagnosis, advice, medicines and a follow-up date after a visit has started (and up to 7 days after it ends), keeps private notes the patient never sees, and *issues* it. A draft is invisible to the patient. After issuing, corrections are allowed for 24 hours (the version number goes up, the patient is told); after that the record is fixed. Content is encrypted at rest. Only the doctor and the patient who booked can read it (including visits booked for family members); receptionists, support agents and admins cannot. The patient reads and prints it from `/prescriptions` (print to PDF); notifications say a summary exists, never what is in it.

**Verified:** see `docs/QA_TEST_PLAN.md` (Phase 10 section): API tests for each feature, web component tests, and a real-browser end-to-end spec that walks the whole journey (doctor writes and issues, patient is told and reads it, patient reviews, doctor reports, admin hides, support replies with a private note, admin suspends and reinstates). The browser test found a real bug in this work (the header's notification count made a privileged account that had not set up two-step verification get redirected away from the set-up page); fixed, with a unit test.

**Decisions I made (change if you disagree):** reviews publish immediately with after-the-fact moderation; 30-day review window, 7-day edit window; 5 open support requests per person; summaries editable for 24 hours after issuing and writable for 7 days after the visit; suspension never auto-cancels bookings (consistent with the earlier open question); support agents see a person's contact details (audited) because they need to reach them.

**Still not done / open:**
- **Telemedicine and prescription law.** The summary is a *visit summary for the patient's records*, not a verified legal e-prescription: there is no doctor signature, no registration-number enforcement (a number is shown only if the doctor has one on file) and none of the NMC telemedicine rules (identity, consent, drug schedule restrictions). Needs legal review before it is used for online visits or called a prescription in the product.
- Notification text is English only (Hindi templates, push and WhatsApp are still not built), so inbox messages are in English even for a Hindi-language patient.
- Doctor, organization, admin and support screens are English only; the Hindi strings for the patient screens are unreviewed.
- Not in the mobile app. No PDF file (the browser prints to PDF). No email to staff when a support request arrives (they work the queue). No SLA timers or routing by category. No doctor replies to reviews. No bulk tool for the appointments of a suspended provider.
- `DATA_ENC_KEY` now also protects prescriptions and support messages, so the key-management and rotation plan the earlier reports asked for matters more.

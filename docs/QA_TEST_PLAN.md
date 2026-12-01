# QA & Test Plan

| Layer | Tool | Scope |
|---|---|---|
| Unit | Vitest | state machine, policies, token/OTP logic, money/commission math |
| API integration | Vitest + Supertest against real PostgreSQL | auth, RBAC, tenant isolation, booking, webhooks, refunds |
| Concurrency | Vitest, N parallel booking requests on real Postgres | **N concurrent bookings of one slot → exactly 1 succeeds** |
| Web E2E | Playwright | search → book → pay (mock) → manage |
| Mobile | flutter test, integration_test | auth, search, booking |

## Critical acceptance
1. Concurrent requests never create two overlapping active reservations for the same doctor (also verifies DB constraint directly with raw inserts).
2. Duplicate webhook delivery is processed once.
3. A patient cannot read another patient's data; an org cannot read another org's data; a receptionist cannot read medical records; support agent has no implicit medical access.
4. Unverified doctors are never returned by public search as bookable.

## Phase 1 test checklist
- [ ] OTP: expiry, attempt limit, rate limit, single use
- [ ] Refresh rotation + reuse detection revokes family
- [ ] Argon2id login, wrong password, lockout throttling
- [ ] RBAC middleware: allow/deny matrix per role
- [ ] Privileged user without MFA is denied privileged permissions
- [ ] Error envelope/no internal leak; request id present
- [ ] Logs contain no tokens/OTPs

## Manual QA checklist (per release)
Accessibility (keyboard, contrast), Hindi/English switch, slow network/skeletons, empty/error states, mobile viewport, payment failure & retry, hold expiry.

## Phase 2 checklist (all automated, test/providers.test.ts)
- [x] Only DOCTOR can onboard; profile starts DRAFT/non-bookable; status & bookability not client-writable
- [x] Submission reports missing items; double submit refused
- [x] Credentials: cannot attach another doctor's document; storage keys never exposed; content-type allow-list
- [x] Admin queue closed to patient/doctor/support and to admins without MFA
- [x] State machine: no SUBMITTED→VERIFIED shortcut; confirm + reason required; resubmission after rejection
- [x] Suspension/reinstatement toggles bookability atomically; no location ⇒ not bookable
- [x] Credential viewing and every review audited
- [x] Tenant isolation: org A gets 404 on 13 cross-tenant operations against org B (incl. B's clinic id via A's path); data unchanged
- [x] Invites: token never in API/list/DB, single use, re-invite revokes, expired/revoked fail, email+role must match
- [x] Receptionist: reads clinics/doctors, cannot manage staff/clinics, locked out of other tenants and admin routes
- [x] Org verification/suspension, branch removal, member removal, doctor detach all recompute bookability
- [x] Org admin without MFA blocked from org endpoints
Not yet covered: concurrent review of the same provider by two admins; org-level pagination limits.

## Phase 3 checklist (test/discovery.test.ts, 24 tests + 1 CI-only)
- [x] Visibility: draft, submitted, suspended, unverified-org, deleted-clinic and **stale-flag** (status not VERIFIED but flag true) providers are hidden from search, profile and clinic pages
- [x] Inactive doctor–clinic link removes the doctor
- [x] No email/user id/storage key/password hash in any public response
- [x] Filters: specialization, locality, city (case-insensitive), PIN, experience, fee range, ONLINE fee semantics, date by weekday/mode/whole-day leave
- [x] Text: name, Hindi name, specialization (English + Hindi), bio; LIKE wildcards literal; SQL-injection strings inert
- [x] Sorting: fee, experience, rating (unrated last), distance; relevance orders stronger match first
- [x] Radius search + distance (Haversine); one row per doctor at nearest clinic; pagination totals
- [x] Ratings: null without reviews; only PUBLISHED counted; reviewer identity never exposed
- [x] Validation errors for past/invalid dates, half a geo point, radius without point, bad sort, oversize page
- [x] Public rate limit returns 429
- [ ] **PostGIS branch** equals Haversine branch: written, runs only when TEST_DATABASE_URL points at PostGIS (CI). Not executed locally.
Performance (5,000 doctors, 7 query shapes x10, local Postgres, Haversine path): p50 55 ms, p95 200 ms, max 240 ms. Not representative of production data volume or network.

## Resolution-pass checklist (167 API tests pass, 1 CI-only skipped)
- [x] TOTP replay (same step, older step, concurrent reuse) and window limits; recovery codes: hashed, single use, lockout, regeneration needs MFA, not valid for enrollment
- [x] Approval notes enforced; organization review history; concurrent reviews serialized (doctor and organization)
- [x] Re-verification flow including removal from public search and return after fresh approval
- [x] Upcoming-appointment guards (clinic, detach, member) and non-blocking past/cancelled appointments
- [x] S3 signed policy (key, type, size range, KMS) and download URLs; MSG91/SES request construction; routing; invite fragment links
- [x] Production configuration matrix (10 refusals) and adapter factory
- [x] Rate-limit store wiring; error-reporter hook (5xx only, failure-safe)
- [x] OpenAPI route coverage in both directions (mutation-checked) and schema fidelity
- [x] Architecture rules (cycles, repository/controller isolation) with planted-violation proof
- [x] Static infrastructure checks (CI YAML, compose, Dockerfile COPY sources, .dockerignore, .env.example completeness)
- [ ] Not executed anywhere: Docker build, GitHub Actions run, live S3/SES/MSG91/Redis/Sentry, PostGIS branch

Load (HTTP, 5,000 doctors, one machine): concurrency 10 gives P95 164 ms; concurrency 25 gives P95 317 ms and P99 676 ms.


## Phase 4 checklist (314 API tests pass, 1 CI-only skipped; run 3 times consecutively without flakiness)
**Critical acceptance: concurrent requests never create overlapping active bookings for one doctor.**
- [x] 20 patients race one slot over HTTP, 5 rounds: exactly one 201, 19 conflicts, one live reservation per slot
- [x] 16 patients on 16 distinct slots all succeed (no false conflicts); 24-patient storm of bookings + cancels + rebooks keeps every invariant
- [x] Stale expired hold never blocks: 6 racers, one winner, the lapsed appointment is expired by the winner's transaction
- [x] Same patient: 10 parallel requests with one Idempotency-Key → one appointment (one 201, nine replays); 5 parallel with different keys → one; unpaid-hold cap holds under parallel requests
- [x] Approve vs reject, six simultaneous cancels (one transition, one event), approve vs cancel: no confirmed slot behind a cancelled appointment
- [x] Late payment racing the expiry sweep (10 rounds), two reschedules into one slot (loser keeps its original slot), three simultaneous sweeps expire each hold once
- [x] Global invariants asserted after every race: no overlapping live reservations; every live reservation has an appointment in a matching state; every active appointment holds a live reservation
- [x] **Mutation-checked**: dropping `slot_no_overlap` produces multiple winners and the invariant check fails; weakening the compare-and-set makes the approve/reject and cancel race tests fail

**Booking and validation (29):** three booking models; server-priced; 6 invalid-time cases, mode windows, lead time (fixed clock) and horizon; doctors/locations not bookable → 404; online/payment-mode rules; dependents (own only); auth and idempotency header; sequential conflicts; one person cannot double-book (and a failed attempt leaves no residue); anti-hoarding; idempotency (replay, different body 422, per-user scope, failure does not burn the key); slot listing (booked/held/leave/expired hold, multi-day, mode, timezone).

**Lifecycle (30):** approve/reject (staff, other org, other doctor, patient), approval window expiry, check-in window, start/complete (doctor only), no-show timing, illegal transitions, cancellation policy (early, late, provider, unpaid hold, configurable window, idempotent), rescheduling (atomic, replay, failed move leaves original untouched, limits, window, request-mode approval, between locations), sweep, configurable holds, payment hand-off (confirm, replay, late revival, slot lost, not payable, no HTTP route can mark paid).

**Governance (22):** schedule rules (overlap, validation, edits never cancel appointments, who may manage), leave (conflicts, cancel-with-consent, in-progress, validation), re-verification and suspension while appointments exist, role-scoped views (no contact details or internal ids, reception never sees the reason), non-participants get 404 on every action, list scoping/filters/pagination, malformed ids → 404 across modules, search date filter ≡ slot listing across 8 doctor situations × 3 modes, outbox payloads carry ids/times only, relay order/retry/parking/no-duplicate delivery with three concurrent relays.

**Also:** 5 state-machine unit tests (all 100 status pairs), 20 slot/timezone unit tests (incl. DST), 7 database self-check tests, 20 credential-scanning tests (ClamAV protocol against a fake clamd, content sniffing, S3 read/remove, full pipeline).

**Performance (real HTTP, real PostgreSQL, one machine, load generator + API + DB share the CPU):** one booking p50 62 ms; concurrency 5 → 35/s, p95 303 ms; concurrency 10 → 40/s, p95 417 ms; concurrency 25 → 40/s, p95 824 ms (queueing; throughput saturates near 40/s here). 60-way race for one slot: exactly one winner, 59 clean conflicts, p95 about 1.7 s while all 60 requests are in flight. Not a capacity plan.

- [ ] Not executed anywhere: Docker build, GitHub Actions, live S3/SES/MSG91/Redis/Sentry/ClamAV, PostGIS branch


## Phase 5 checklist (430 API tests pass, 1 CI-only skipped)
Suites: `refund-policy.test.ts` (8), `payments-adapter.test.ts` (Razorpay adapter against a fake HTTP layer, mock gateway, webhook sanitising), `payments-flow.test.ts` (32), `refunds.test.ts` (24), `notifications.test.ts` (16), `payments-e2e.test.ts` (7), `jobs.test.ts` (scheduler, outbox backoff), plus new `db-check` cases (index guards) and the extended config/OpenAPI suites.

| Area | Verified by tests |
|---|---|
| A client cannot mark a booking paid | forged signature; valid signature but gateway not captured; wrong amount; payment for another order; another patient's order; no confirm/pay/patch route exists |
| Webhooks | missing/wrong/altered signature; missing event id; non-JSON and empty bodies; duplicate event id not reprocessed (not even re-read from the gateway); different events about one payment applied once; PII dropped; unknown order and event types acknowledged; gateway outage returns 500 then the retry succeeds; mismatch parked, not retried; webhook racing the checkout callback applies once |
| Late, duplicate, orphaned payments | revived when the slot is free; refunded in full when the slot was taken or the booking cancelled; duplicate payment refunded; crash between capture and booking repaired by reconcile; approval lapse after payment refunds, never revives; payment racing hold expiry (6 rounds) and racing another patient for the same slot (5 rounds) always ends consistent |
| Refund amounts | provider cancel/reject/leave 100%; patient in time 100%; patient late 50%; withdrawn request 100%; no-show 0%; both shares configurable; rounding down; pay-at-clinic none |
| Refund exactly once | many parallel triggers on a slow gateway: one row and one gateway call; duplicate events; lost response adopted not repeated; dead worker recovered; outage backoff; exhausted retries then admin retry; gateway rejection then retry; refunds capped under concurrency; a dozen paid bookings cancelled under full concurrency |
| Notifications | recipients per event; idempotent enqueue; each row sent once with 12 concurrent workers; retry/backoff/DEAD; suspended recipient skipped; SMS only with a DLT template and a phone; visit reason never appears anywhere; templates render for every mode; reminders once each, not for late bookings, new time after reschedule, never for unconfirmed or cancelled |
| Jobs and outbox | no self-overlap, failure isolation, graceful stop; outbox backoff, parking after 10; a failing consumer retries the event without repeating the other consumer's effects |
| Settlement | gross, commission, net in paise, once; none for pay-at-clinic; default commission 0 |
| Startup | production refuses the mock gateway, missing secrets, equal secrets, jobs off, bullmq without Redis; missing money-safety indexes stop the API |

### Mutation checks (each breaks one safeguard and must be caught)
| Broken safeguard | Caught by |
|---|---|
| refund claim no longer exclusive | many-triggers, lost-response, dead-worker tests (needed a slow mock gateway to expose it; the first version of the test missed it) |
| never adopt an earlier gateway refund | lost-response, dead-worker |
| revive instead of refund after approval lapse | approval-lapse test |
| checkout signature not checked | forged-signature test |
| amount not compared / order not compared | wrong-amount (2 tests) / wrong-order |
| duplicates not detected | duplicate-payment test |
| webhook signature not checked | signature test |
| processed webhook events reprocessed | redelivery test |
| refund cap removed | cap test; one-per-trigger lookup removed also caught |
| notification dedupe removed | 3 tests |

### Performance (one machine; load generator, API and database share CPU; mock gateway, so gateway latency is NOT included)
Create order: p50 28 ms, p95 49 ms. Webhook confirmation (sequential): p50 78 ms, p95 122 ms. 24 checkout callbacks at once: about 28 per second, p95 861 ms (each does a gateway read and takes per-appointment locks). Outbox relay drained the backlog in 6 passes. Real gateway latency will add to every confirmation.

### Test-environment notes
- The test database is shared between files, so unprocessed outbox events and queued mail from one file can be picked up by another. Phase 5 tests drain first and assert per payment or per user, never on global counts.
- One earlier Phase 4 date test is sensitive to a run crossing midnight IST (it failed once at about 00:00 and passed on every rerun).


## Phase 6 checklist (447 API tests, 49 web unit and component tests, 20 browser end-to-end tests)

**Web unit and component tests (`apps/web/tests/unit`, Vitest + Testing Library, 49):** money formatting and exact rupee-to-paise parsing (no floating point); IST dates and time zones; Hindi catalog has every English key and identical `{placeholders}`, no untranslated strings, and no claims the product does not make; error messages are plain and never show internals; `?next=` only follows same-site paths; the API client sends the CSRF token, refreshes once on 401, never refreshes sign-in itself, and survives non-JSON failures; form labels/hints/errors are wired for screen readers; tabs follow the keyboard; the payment panel (mock and Razorpay paths, dismissed checkout, failed payment, gateway down, expired hold) never sends an amount and relays only the checkout result for verification; the slot picker shows the clinic's time zone, groups by day and fixes the visit type when rescheduling; provider buttons appear exactly as the server's `actions` flags say; decline needs a real reason; cards invent no rating and never show the visit reason.

**Browser end-to-end tests (`apps/web/tests/e2e`, Playwright + Chromium against the real API, a real Postgres with every migration, the real background jobs, and capturing SMS/email/payment providers, 20):**
| Journey | What is proven in a real browser |
|---|---|
| Patient books | search, open profile, choose a slot, be sent to sign in and returned, sign in by mobile code, book, see it confirmed with the reason, find it in the list, cancel |
| Two patients, one slot | the second sees "just taken", stays on the page, nothing is booked |
| Pay online, doctor cancels | order priced by the server, pay, confirmed; the doctor cancels from their dashboard; the refund is paid by the background jobs and appears on the patient's page |
| Family | add a member, book for them, doctor sees that person, the member cannot be removed while booked |
| Hindi | language switch changes the page, the `lang` attribute, persists on reload, prices unchanged |
| Doctor onboarding to patient discovery | register with email code, create profile, add location, system lists what is still missing, submit; admin must set up two-step verification (real TOTP computed in the test), starts review, cannot approve with a vague note or without confirming, approves; the doctor then appears in public search |
| Request-mode doctor | patient sends a request, doctor approves from the dashboard, patient sees it confirmed |
| Organization and invites | clinic admin registers, is forced through two-step setup, creates organization and branch, invites a receptionist; the invitation link works once, the token leaves the address bar, the receptionist sees appointments but no Team or Branches tabs |
| Schedule | doctor sees, adds and (when overlapping) is refused a window; adds time off |
| Access | signed-out visitors go to sign-in and back; a hostile `next=//evil.test` is ignored; patients, doctors and admins are told when a page is not theirs and the API independently returns 403; unknown ids look like missing ones; sign-out ends the session |
| Accessibility | axe (WCAG 2.1 A and AA) finds no serious or critical issue on 21 page states including dialogs, in English and Hindi |
| Small screens | at 375 px nothing scrolls sideways and no control is under 24 px |

**What the browser tests found (all fixed):** patients could not be told apart from a family member on their own bookings (`bookedFor`); a malformed doctor id asked visitors to sign in instead of saying "not found"; an invited receptionist's account was created but not signed in, and the browser did not know the address; green status badges failed AA contrast; day tabs made the doctor page scroll sideways on a phone; selected-slot count text failed contrast.

**Other fixes in this phase:** two refunds finishing at the same moment could leave a fully refunded payment shown as only partly refunded (found by a flaky test, fixed with a row lock and a regression test that fails without it).

**Not covered by any test:** Razorpay's real Checkout (only a stand-in `window.Razorpay`), uploading a document straight to a real S3 bucket from the browser (the end-to-end tests attach an already-scanned document instead), Firefox, Safari and real phones, a screen reader used by a person, and visual design review. Automated accessibility checks find roughly a third of real problems; they do not replace testing with assistive technology.

**How to run:** `pnpm --filter @doctorconnect/web test` (unit), `pnpm --filter @doctorconnect/web test:e2e` (builds the app, starts both servers, runs the browser suite).


## Phase 7 checklist (mobile: 46 unit, 50 widget, 20 contract tests; 1 real-engine smoke run)
| Suite | What it proves |
|---|---|
| Unit (`test/unit`, 46) | money in paise with Indian grouping and exact rupee parsing; Indian time and day arithmetic across midnight and month ends; release builds refuse non-https addresses; English and Hindi catalogs have identical keys and `{placeholders}`, every wording key used in the code exists, no unsupported claims; API client: bearer header, envelope, page metadata, one refresh on 401, **concurrent failures share one refresh**, refused refresh ends the session, a server error during refresh does not, network failures typed, no refresh on sign-in calls; models parse **real recorded API responses**; repositories send exactly the intended requests (no price or status from the phone, idempotency headers); the pay-now step with fake gateways (confirmed, pending, failed, cancelled, unavailable, test gateway refused in release) |
| Widget (`test/widget`, 50) | sign in (bad number never reaches the server, wrong code shows the server's reason, return to the page that needed sign-in, hostile `next` ignored, stored session restored); search (honest labels, filters sent exactly, invalid fee refused, empty and error states with no internals, paging without mixing searches); booking (consent required, one request on a double tap, **same key on retry, new key when inputs change**, signed-out redirect and return); appointment detail (pay with server confirmation, closed payment sheet, cancel rule explained, late-cancel warning, refund shown, reschedule, another patient's appointment looks missing); family; language switch; sign-out; a session ended by the server mid-use; Flutter's accessibility guidelines (tap target size on Android and iOS, labels, contrast) on six screens; every main screen at 200% text and 320 px in English and Hindi |
| Contract (`test/contract`, 20, `node tool/contract.mjs`) | The real app code against the **real API and database**: SMS-code sign-in, refresh rotation, replayed refresh token (stolen copy) ends the session, sign-out revokes, search and slots, booking with same-key replay and a reused key with a different request refused, **20 phones racing for one slot: exactly one wins**, reschedule and cancel, request-mode booking, online consultations refused while switched off, pay through the development gateway then the doctor cancels and the **refund appears**, forged signature refused, family booking, another patient's family member invisible, signed-out and wrong-role access refused |
| Real-engine smoke (`node tool/smoke_web.mjs`) | The compiled app boots on the real Flutter engine in Chromium, loads real search results from the real API, opens a doctor page showing real slots in Indian time and Hindi script, with no browser errors. Screenshots were inspected by eye |

**What these found (all fixed):** the Android release manifest had no `INTERNET` permission (a release app could not connect); a retry after a failed booking used a new idempotency key (a lost reply could book twice; web had the same flaw); text controllers were disposed while their dialog was still closing (cancel and add-family dialogs); the language switch and phone field failed contrast; the bottom navigation wrapped; day chips clipped at large text; non-Latin text depended on whichever font a phone happened to have.

**Not covered:** the app has **never run on Android or iOS** (no Android SDK here, no Mac), so the native Razorpay sheet, secure storage on a device, back-button behaviour, keyboard handling on real keyboards, push, deep links and store packaging are untested. Windows desktop could not be built (Flutter 3.16.5 expects Visual Studio 2019). TalkBack and VoiceOver were not used by a person.

**How to run:** `cd apps/mobile && flutter test` (unit and widget; contract tests skip), `node tool/contract.mjs` (starts the API harness, runs the contract tests, stops it), `node tool/smoke_web.mjs`, `node tool/gen_strings.mjs` after changing the web catalog.



## Phase 8 checklist (video: 16 API tests, 5 web component tests, 4 mobile widget tests)
- Waiting room: patient first gets no token and opens no room; doctor sees them waiting; patient joins only after the doctor.
- One room under simultaneous joins; loser rooms closed. Tokens expire at end of window.
- Window: too early (409 with opening time), after close, cancelled, in-person, flag off.
- Access: stranger, other doctor, front-desk staff, signed out; family visit joined by the account holder.
- Ending: only the doctor; room closed; appointment completed; idempotent; a room that cannot be closed does not block it.
- Provider outage: plain 503, nothing half-done, retry works. Config: mock refused in production, Daily needs key and domain.
- Daily adapter against a fake HTTP layer (never a live account).

## Final run (2026-11-24, after policy work and cleanup)
API 483 pass, 1 skipped (PostGIS, CI only), 33 files. Web 59 unit and component tests; 20 browser end-to-end tests (under the new CSP). Mobile: analyzer clean, 104 unit and widget tests, 20 contract tests against the real API. Added this pass: reschedule proposals (12 API, 3 web, 4 mobile), visit-reason encryption (6), content-security-policy (2), video (21 API incl. the full journey, 5 web, 4 mobile).


## Phase 10 checklist: reviews, notification centre, support, account administration, visit summaries (2026-12-01)
**Numbers (last full run):** API 531 pass, 1 skipped (PostGIS, CI only), 38 files; web 73 unit and component tests; 23 browser end-to-end tests (3 new, under real Chrome), including the accessibility scans.

| Area | Where | What the tests pin down |
|---|---|---|
| Reviews | `test/reviews.test.ts` (9) | only the booking patient, only a completed visit, once (four racing submissions give one row), 30-day and 7-day windows, deleted reviews leave no rating, a family visit is reviewed by the booker, no reviewer identity anywhere, doctor report, moderator hide and restore, hidden review cannot be edited back, audit trail, support agents cannot moderate |
| Inbox and preferences | `test/inbox.test.ts` (11) | inbox mirrors email, unread counts, first read time kept, other people's ids are 404, email and SMS rows never appear in the inbox, no visit reason stored, paging, preferences validated strictly, email off / SMS off / reminders off, suspended people get nothing, handling an event three times at once writes one inbox row |
| Support | `test/support.test.ts` (9) | encrypted at rest, caps, appointment link only to one's own visit, privacy between users, internal notes never reach the filer, notified without saying what the reply says, reopen and close rules, queue filters, staff see date and doctor but no medical content, access limited to staff |
| Account administration | `test/admin-users.test.ts` (9) | search by name, email, phone; no secrets in rows; view is audited; suspend ends sessions at once and blocks sign-in; cannot suspend self or an admin; doctor leaves search and cannot be booked but appointments are kept and counted; reinstate restores only a still-verified doctor and never skips email verification |
| Visit summaries | `test/prescriptions.test.ts` (10) | draft invisible to the patient, private notes never leave the doctor, stored encrypted, notified once however many issues, 24-hour correction window and lock, 7-day write window, every other role gets nothing, family visits, the patient's list |
| Existing suites touched | `test/notifications.test.ts`, `test/discovery.test.ts` | delivery-row helper now excludes `IN_APP`; a hidden-review fixture gets a reason (new CHECK). A hard-coded month ("Nov") in an SMS test, which only passed in November, is now date-independent |
| Web components | `tests/unit/engagement.test.tsx` (14) | review card (form, keyboard rating, edit, hidden, window passed, load failure), bell, visit summary never shows private notes, MFA redirect rule |
| Browser | `tests/e2e/engagement.spec.ts` (3) | the whole journey in Chrome: doctor writes and issues, patient told and reads it, review, doctor report, admin hides, public rating disappears; preferences persist; support reply with a private note, support agent cannot reach admin pages, admin suspends and reinstates, suspended patient is signed out |

**Bugs found by the browser tests while building this (all fixed):** the header's notification count redirected a privileged account away from two-step set-up (now a quiet query, with a unit test); the bell's accessible name did not contain its visible text (axe, fixed); preference checkboxes looked unresponsive until the network answered (now instant, then confirmed).

**Test-infrastructure fixes:** the web unit tests registered the jest-dom matchers through a CommonJS path that failed when a test file was run on its own; they are now registered explicitly in `tests/unit/setup.ts`. `apps/web/playwright.local.config.ts` runs the browser tests with an installed Chrome on a machine without Playwright's own browsers (`npx playwright test -c playwright.local.config.ts`, after building with the e2e variables in `scripts/e2e.mjs`).

**Not covered:** no test of the Hindi screens for these features beyond the shared key check; no mutation checks yet (break a safeguard, see a test fail) for the new access rules; the dependency-rule checker still cannot run under TypeScript 7, so module boundaries for the new modules were checked by hand (no cross-module repository or controller imports).

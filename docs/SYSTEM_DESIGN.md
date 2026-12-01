# System Design

## 1. Style
Modular monolith (Node 20+/Express/TypeScript), PostgreSQL + PostGIS, Redis + BullMQ, S3. One deployable API, one worker process (same codebase), three Next.js surfaces (patient, provider/org, admin — one Next app with route groups initially), one Flutter app.

## 2. Monorepo layout
```
apps/
  api/            Express API + workers
  web/            Next.js (patient, provider, org, admin route groups)
  mobile/         Flutter
docs/
infra/            docker, compose, deploy
```
pnpm workspaces. A shared Zod/types package will be introduced when a second consumer (Flutter excluded) needs it; until then web defines its own request schemas.

## 3. Backend module structure
`apps/api/src/modules/<name>/{routes,controller,service,repository,validators,types}.ts` + `__tests__/`.
Rules:
- Controllers: parse (Zod) → call service → shape response. No business logic.
- Services own business rules and transactions; repositories own Prisma access.
- Modules talk only through other modules' **service public API** (`index.ts`); no importing another module's repository. Enforced by `dependency-cruiser` in CI (no cycles, no cross-module repository imports).
- Cross-cutting in `src/platform/`: config, db, logger, errors, http (response/error envelope, request id), auth middleware, rbac, audit, outbox, queue, adapters.

## 4. Adapters (replaceable integrations)
`PaymentProvider` (Razorpay, Mock), `SmsProvider` (MSG91, Console), `EmailProvider` (SES, Console), `WhatsAppProvider`, `PushProvider`, `VideoProvider` (100ms/Daily, Mock), `StorageProvider` (S3, Local-dev), `GeoProvider` (Google Maps). Selected by env; Mock/Console are the dev/test defaults. **An integration is only described as working once tested against its sandbox.**

## 5. Appointment engine (critical)
- `SlotReservation` table with a PostgreSQL **exclusion constraint** (`btree_gist`): `EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status IN ('HELD','CONFIRMED'))`. Overlap is rejected by the DB regardless of app logic.
- Booking flow (single transaction): validate availability rule/exception → insert HELD reservation (expiry `now()+hold_ttl`) → insert Appointment (`PENDING_PAYMENT` or `PENDING_APPROVAL` or `CONFIRMED`) → write outbox event.
- Idempotency: `Idempotency-Key` header stored in unique `(user_id, key)`; replays return the original result.
- Expiry: BullMQ repeatable job releases expired HELD reservations and moves appointments to `EXPIRED`; the exclusion constraint's predicate ignores expired holds only after status flips, so expiry job also runs lazily inside booking (expired holds for the target slot are released in-transaction first).
- State machine: explicit transition table in `appointments/state-machine.ts`; any illegal transition throws. Transitions are the only writer of `appointment.status`.
- Transactional outbox: `OutboxEvent` rows written in the same transaction; a worker publishes to notification queue with at-least-once semantics.

## 6. Payments
Order created server-side → client pays via Razorpay → **webhook** (signature verified, `event_id` deduplicated in `PaymentWebhookEvent`) moves Payment→CAPTURED and confirms the appointment. A client "verify" call re-checks signature server-side but is not the sole authority. Late payment after hold expiry → automatic refund path. Settlement ledger records commission as integer paise.

## 7. Search
Postgres FTS (`tsvector` on doctor name/specialty/bio) + PostGIS `geography(Point,4326)` on clinics. `SearchService` interface so OpenSearch can replace the implementation. Ranking = weighted relevance + availability + distance + verified boost; sponsored results flagged `sponsored: true`.

## 8. AuthN/AuthZ
- Access JWT (15 min, in memory / Authorization header for mobile; HTTP-only SameSite cookie for web) + rotating opaque refresh token (hashed in DB, reuse detection revokes the session family).
- OTP (hashed, 5-min expiry, attempt limit, rate-limited per phone+IP). Argon2id for passwords. TOTP MFA required for privileged roles.
- RBAC: role → permission set; resource-scope checks (`ownsPatient`, `memberOfOrg`, `assignedDoctor`) in services via a central `authorize(actor, permission, resource)` policy. Tenant isolation via organization-scoped queries in repositories.

## 9. Observability
pino structured logs with request IDs and redaction (tokens, OTPs, secrets); Sentry; `/healthz`, `/readyz`.

## 10. Environments
Local: Postgres(+PostGIS) and Redis via Docker Compose (or locally installed). CI: service containers. Staging/prod: container images, managed Postgres/Redis, S3 with SSE-KMS.

## 11. Key risks
| Risk | Mitigation |
|---|---|
| Double booking | DB exclusion constraint + concurrency tests |
| Payment/state drift | Webhooks authoritative; reconciliation job |
| PHI leakage | Consent + access log + minimal DTOs + no PHI in notifications/logs |
| Fake doctors | Manual credential review, admin-only `VERIFIED` transition, audit |
| Scope size | Phased delivery with approval gates |
| Local env lacks Docker/Postgres | See IMPLEMENTATION_PLAN "Environment" |

## Appointment engine: as built (Phase 4)

**Layers of protection against double booking (any one failing is caught by the next):**
1. *Schedule validation*: the requested instant must sit exactly on a slot boundary of an active weekly window in the clinic's timezone, inside the lead time and booking horizon, outside leave (`availability/slots.ts`, one definition shared by slot listing and booking; the SQL behind the search `date` filter mirrors it and is tested against it).
2. *Per-doctor advisory lock* (`pg_advisory_xact_lock`) serializes everything that allocates or frees one doctor's time; this prevents the deadlocks that raw concurrent inserts caused in Phase 1. A per-patient lock is taken first (fixed order: patient, then doctor) so a patient's holds cannot exceed the cap in parallel.
3. *`slot_no_overlap` exclusion constraint* on live reservations (`HELD`/`CONFIRMED`). This is the real guarantee: dropping it makes the race tests fail (mutation-checked).
4. *`appt_person_no_overlap` exclusion constraint*: one person (patient + dependent or self) cannot hold overlapping active appointments with anyone.
5. *Startup self-check* refuses to run the API if either constraint, a required extension, UTF-8 encoding or (in production) a real locale is missing.

**One writer for status.** `AppointmentsService.transition()` is the only code that writes `Appointment.status`. It validates against `state-machine.ts`, applies a compare-and-set (`UPDATE ... WHERE status = <expected>`) so two racing actors cannot both win, syncs the slot reservation (CONFIRMED / HELD with deadline / RELEASED / EXPIRED), and writes the outbox event and audit entry in the same transaction.

**Holds and expiry.** A hold is a `HELD` reservation with a deadline. Expired holds are released (a) lazily inside the next booking for that doctor and (b) by a sweep every 30 s. Slot listing treats a lapsed hold as free immediately.

**Idempotency.** `Idempotency-Key` is claimed in the same transaction as the booking (unique `(user, key)`); concurrent duplicates block on the unique index, then replay the stored response. Failed attempts do not consume the key.

**Payments (hand-off only).** `confirmPayment()` is idempotent and handles late payments: if the hold lapsed but the slot is still free the booking is revived; otherwise it returns `SLOT_LOST` with `refundRequired` so Phase 5 can refund. Payments for cancelled/rejected bookings return `NOT_PAYABLE`.

**Provider schedule changes.** Editing or deleting weekly windows only stops new offers; existing appointments are honoured. Leave over booked time requires an explicit choice (refuse or cancel for free). A re-verified or suspended doctor leaves public search and cannot take new bookings, but existing appointments stay fully workable; suspension reports how many are affected and leaves the decision to a human.

**Cancellation and rescheduling policy (defaults, configurable).** Free until `CANCEL_FREE_HOURS` (2 h) before start; later patient cancellations are flagged `cancelledLate` and are not refund-eligible; provider cancellations are never late. Patients may reschedule up to `MAX_RESCHEDULES` (2) times and not inside the free window; providers are not limited. A patient moving a booking of a request-mode doctor sends it back for approval.

**Outbox.** Events are written transactionally and relayed at-least-once (`FOR UPDATE SKIP LOCKED`). As of Phase 5 the relay is running, retries with exponential backoff and parks an event after 10 failures; consumers (payments, notifications) are idempotent. See 'Payments, refunds, notifications and jobs: as built (Phase 5)'.

**Time.** All instants are UTC; clinic-local wall time is used only to expand weekly windows (DST-safe, unit-tested with New York). The engine takes an injectable clock for deterministic tests.


## Payments, refunds, notifications and jobs: as built (Phase 5)

**Payment gateway port** (`adapters/payments.ts`): `createOrder`, `fetchPayment`, `capturePayment`, `createRefund`, `listRefunds`, signature verification. `RazorpayGateway` (REST, Basic auth in a header, 10 s timeout, errors classified retryable or final, secrets never in error text) and `MockGateway` (development and tests only; refused in production). The Razorpay adapter has **only been run against a fake HTTP layer**.

**One path to "paid".** `PaymentsService.settle(orderId, paymentId)` is called by both the checkout callback and the webhook. It (1) finds our order, (2) reads the payment from the gateway, (3) requires the same order, amount and currency, (4) captures it if it is only authorized, (5) under a per-appointment lock records `CAPTURED` (or `DUPLICATE` if the appointment already holds a captured payment), writes an outbox event and an audit entry, then (6) hands the booking to the appointment engine. `Payment.appliedAt` records that the engine has acted on the payment; a captured payment with `appliedAt` null is repaired by the reconcile job.

**Late payments.** A payment for a booking whose hold lapsed revives it if the slot is free; if not, or if the booking was cancelled, it is refunded in full (trigger `LATE_PAYMENT`). A booking that was paid and *then* ended (approval window lapsed, doctor rejected, cancelled) is refunded per policy and **never revived**: `appliedAt` distinguishes the two.

**Refund policy** (`refund-policy.ts`, pure, integer paise, rounding down): provider or system ends the booking (cancel, reject, expiry) 100%; patient cancels in time 100%; patient cancels a confirmed visit inside the free window `LATE_CANCEL_REFUND_PERCENT` (default 50); no-show `NO_SHOW_REFUND_PERCENT` (default 0).

**A refund moves money once.**
1. One `Refund` row per `(paymentId, triggerKey)` (unique index) and the amount is capped by what has not been refunded, computed under a row lock.
2. A worker **claims** the row with a compare-and-set and increments `attempts` at claim time.
3. If `attempts > 1` (an earlier attempt may have reached the gateway) the gateway's refund list is searched for our refund id (sent as the `receipt`) and any match is adopted instead of creating another.
4. Outage or timeout: retried with exponential backoff (5 s doubling, capped at 15 min). Gateway rejection, or 8 failed attempts: `FAILED`, an operator event is raised, and an admin can retry.
5. `refund.processed|failed` webhooks and a periodic sync job bring `PENDING` refunds to their final state. A processed refund is never moved backwards.

**Outbox** (`outbox.service.ts`): now started. Failures back off exponentially (`nextAttemptAt`), are parked as `FAILED` after 10 attempts, and store a scrubbed `lastError`. `eventDispatcher` (src/jobs.ts) gives each event to the payments consumer, then the notifications consumer; all consumers are idempotent, so a failure in one simply retries the event.

**Notifications.** The outbox consumer maps events to recipients and templates (`NotificationsService.recipients`), creates one row per reachable channel with a unique `dedupeKey` (`event:user:channel`), and a delivery job sends them with `SKIP LOCKED` claims, a 15 s send timeout, backoff, and `DEAD` after 6 attempts. Email goes to any user with an email; SMS only for templates with a DLT template id in `MSG91_SMS_TEMPLATES`. SMS carries a time or an amount only. Nothing clinical, and never the visit reason. Reminders (24 h and 1 h) are enqueued for confirmed visits and are skipped when the booking was made too late for them. English only for now.

**Jobs.** `src/jobs.ts` lists seven recurring jobs: outbox relay (3 s), hold expiry (30 s), refund processing (15 s), refund status sync (5 min), payment reconcile (60 s), reminders (5 min), notification delivery (5 s). `JOBS_DRIVER=interval` runs them in-process on every instance (all are claim-safe, so several instances are correct); `bullmq` makes Redis hold the schedule so each fires once per interval (**compiled but never run against a Redis**); `off` is refused in production.

**Settlement ledger.** On `appointment.completed`, one `ProviderSettlement` row per paid appointment records gross, commission (`PLATFORM_COMMISSION_BPS`, default 0) and net, in paise. It only records what is owed; moving money to providers is not implemented.

**Startup check** now also requires the money-safety unique indexes (one captured payment per appointment, one refund per trigger, one webhook event, one gateway order, one notification per event/recipient/channel).



## Mobile app: as built (Phase 7)
**Scope.** A patient app (`apps/mobile`, Flutter): sign in with a mobile number and a one-time code, search doctors with filters and paging, doctor profile with real open slots, booking (for yourself or a family member), paying online, appointments (upcoming, past, closed), appointment detail with pay, cancel and reschedule, family members, account and language. Doctors, clinic staff and administrators use the web dashboards; the app does not offer their tools.

**Architecture.** Flutter 3.16.5 / Dart 3.2, Riverpod for state, `dio` for HTTP, `go_router` for navigation (signed-out visitors can search and view doctors; appointments, family and account redirect to sign-in and return afterwards; only in-app paths are followed), `flutter_secure_storage` for the session, `razorpay_flutter` for payment. `lib/core` (config, API client, token store, formatting), `lib/data` (models, repositories: the only code that talks to the API), `lib/state`, `lib/features/*` (screens), `lib/ui` (shared widgets and theme), `lib/l10n`.

**Session.** Mobile clients use bearer tokens, not cookies, so there is no CSRF surface. Access and refresh tokens live only in the platform's secure storage (Keystore on Android, Keychain on iOS). On a 401 the client refreshes **once**, and requests failing together **share a single refresh**: refresh tokens rotate, and reusing a rotated one ends the whole session by design. A refused refresh clears the device and returns the person to sign-in; a server error during refresh does not log anyone out; sign-out revokes the session on the server and always clears the device.

**Booking.** The app sends ids and the chosen instant, never a price or a status. One idempotency key per booking intent, **kept when a request fails** (a reply lost after the server booked must return that booking, not create another) and replaced only when the person changes what is being booked. The button is disabled while a request is in flight.

**Payment.** `POST /payments/orders` returns the server-priced order; Razorpay's sheet opens on Android and iPhone; the result is relayed to `POST /payments/verify`, and the app reports whatever the **server** decides (confirmed, still pending and polled, or failed). The development gateway is allowed only in debug builds; a release build refuses it. Platforms without Razorpay (web, desktop) say so.

**Configuration and release safety.** `--dart-define=API_BASE_URL=https://...`. A release build refuses to start without an https address. The Android main manifest now declares `INTERNET` (the Flutter template only adds it to debug builds, which would have produced a release app that cannot connect), disables cleartext traffic and backup; the debug manifest alone allows plain http to the local server. iOS lists the UPI app schemes Razorpay documents.

**Language.** English and Hindi from the **same catalog as the web app** (`apps/web/messages`, compiled to Dart by `tool/gen_strings.mjs`), so wording cannot drift between platforms. Noto Sans Devanagari (SIL OFL) is bundled so Hindi looks the same on every phone. Times are shown in the clinic's zone; exact for India (no daylight saving), and any other zone is labelled as such.

**Accessibility.** Tap targets of at least 48 dp, labelled controls, WCAG contrast, live regions for errors, text at 200% and a 320 px screen without overflow, in both languages.


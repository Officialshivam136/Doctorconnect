# API Specification

Base path: `/api/v1`. The generated OpenAPI document is served at `/api/v1/openapi.json` (generated from the Zod schemas via `@asteasolutions/zod-to-openapi`). This file defines conventions; endpoint detail lives in OpenAPI to avoid drift.

## Envelope
Success: `{ "data": <T>, "meta": { "requestId": "...", "page"?: {...} } }`
Error: `{ "error": { "code": "VALIDATION_ERROR", "message": "...", "details"?: [...] }, "meta": { "requestId": "..." } }`
Internal errors never leak stack traces or SQL; they return `INTERNAL_ERROR` with the request id.

## Conventions
- `X-Request-Id` accepted/generated and echoed.
- Pagination: `?page=1&pageSize=20` (max 100) → `meta.page = {page,pageSize,total,totalPages}`.
- Sorting: `?sort=field:asc|desc` (allow-listed per resource). Filtering via explicit query params.
- Mutations that create money/booking state require `Idempotency-Key`.
- Auth: `Authorization: Bearer <access>` (mobile) or HTTP-only cookie (web, with CSRF header `X-CSRF-Token`).

## Resource groups
`/auth /users /patients /doctors /specializations /clinics /organizations /providers /availability /appointments /payments /consultations /medical-records /consents /reviews /notifications /subscriptions /admin`

## Phase 1 endpoints
| Method | Path | Purpose |
|---|---|---|
| POST | /auth/otp/request | Request OTP (phone or email) |
| POST | /auth/otp/verify | Verify OTP → session (registers patient if new) |
| POST | /auth/register | Email+password registration |
| POST | /auth/login | Email+password login (MFA step if privileged) |
| POST | /auth/refresh | Rotate refresh token |
| POST | /auth/logout | Revoke session |
| POST | /auth/password/forgot, /reset | Account recovery |
| GET | /users/me | Current user |
| GET | /healthz, /readyz | Health |

Later phases add the remaining groups (see IMPLEMENTATION_PLAN).

## Phase 2 endpoints
Auth: `POST /auth/register` now also accepts `role: CLINIC_ADMIN | HOSPITAL_ADMIN` (PLATFORM_ADMIN, SUPPORT_AGENT, RECEPTIONIST are never self-service).

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | /specializations | public | Reference list |
| POST/GET/PATCH | /doctors/me | DOCTOR | Create / read / update own profile (status & bookability are not writable) |
| POST | /doctors/me/submit | DOCTOR | DRAFT/REJECTED → SUBMITTED (422 lists what is missing) |
| POST | /doctors/me/credentials/upload-url | DOCTOR | Signed upload URL + namespaced key |
| POST/GET/DELETE | /doctors/me/credentials[/:id] | DOCTOR | Credential metadata (storage keys never returned) |
| POST/GET | /doctors/me/clinics | DOCTOR | Independent practice location |
| POST | /organizations | CLINIC_ADMIN, HOSPITAL_ADMIN | Register org (type follows role), caller becomes OWNER |
| GET | /organizations/mine, /organizations/:orgId | members | Non-members get 404 |
| PATCH | /organizations/:orgId | OWNER/ADMIN | Rename |
| POST | /organizations/:orgId/submit | OWNER/ADMIN | Submit for verification (needs ≥1 branch) |
| GET/POST/PATCH/DELETE | /organizations/:orgId/clinics[/:clinicId] | read: members; write: OWNER/ADMIN | Branches |
| GET | /organizations/:orgId/doctors | members | Doctors at the org (names/status only) |
| DELETE | /organizations/:orgId/clinics/:clinicId/doctors/:doctorId | OWNER/ADMIN | Detach doctor |
| GET/DELETE | /organizations/:orgId/members[/:userId] | OWNER/ADMIN | Staff list / removal (owner never removable) |
| POST/GET/DELETE | /organizations/:orgId/invites[/:inviteId] | OWNER/ADMIN (ADMIN invites: OWNER only) | Invitations; token emailed, never returned |
| POST | /organizations/invites/accept | signed-in, email must match | Accept (doctor/admin/existing receptionist) |
| POST | /organizations/invites/accept-new | public, rate-limited | Receptionist creates account via token |
| GET | /admin/verifications?type=doctor\|organization&status= | PLATFORM_ADMIN + MFA | Review queue (oldest first) |
| GET | /admin/doctors/:id, /admin/organizations/:id | PLATFORM_ADMIN + MFA | Review packet (credential access audited, signed URLs) |
| POST | /admin/doctors/:id/review, /admin/organizations/:id/review | PLATFORM_ADMIN + MFA | `{action: start\|approve\|reject\|suspend\|reinstate, notes?, confirm}` |

Review rules: approve/reject/suspend/reinstate require `confirm: true`; reject/suspend require a reason; `approve` is only legal from UNDER_REVIEW.

## Phase 3 endpoints (public, unauthenticated, rate-limited at 120/min/IP)
| Method | Path | Purpose |
|---|---|---|
| GET | /doctors | Search. Query: `q`, `specialization` (slug), `city`, `locality`, `pincode`, `lat`+`lng`(+`radiusKm` ≤ 50), `mode` (IN_PERSON/ONLINE), `date` (YYYY-MM-DD, today..+90d), `minFee`/`maxFee` (paise), `minExperience`, `sort` (relevance, distance, fee_asc, fee_desc, experience, rating), `page`, `pageSize` (≤ 50) |
| GET | /doctors/:id | Public profile (404 for anything not publicly bookable) |
| GET | /clinics/:id | Public clinic profile with its bookable doctors |
| GET | /locations/cities | Cities with bookable-doctor counts |
| GET | /locations/localities?city= | Localities in a city with counts |

Search semantics:
- Only publicly bookable doctors are returned; one row per doctor, at the nearest matching location.
- `date` filters on the weekly schedule and whole-day blocks only. It does **not** mean a slot is open; the appointment engine (Phase 4) computes real slots.
- `rating` is `null` when there are no published reviews. `sponsored` is always `false` until a sponsorship feature exists.
- Relevance score = text relevance + schedule availability (0.3) + proximity (up to 0.5, decays over ~5 km) + verified (0.2, constant today).
- Responses never include contact details, user ids, or storage keys.

## Changes in the resolution pass
- `GET /openapi.json` (OpenAPI 3.1, generated from the validators; route coverage is test-enforced).
- `POST /auth/mfa/confirm` now returns `recoveryCodes` (shown once). `POST /auth/mfa/recovery-codes` regenerates them (MFA-verified session). `POST /auth/mfa/verify` accepts a 6-digit TOTP **or** a recovery code (`xxxxx-xxxxx`) and returns `usedRecovery` and `recoveryCodesRemaining`. A TOTP code can be used once; reusing it, or an older step, is rejected.
- `POST /doctors/me/credentials/upload-url` returns `uploadMethod` and `uploadFields`. With S3 this is a multipart POST (send every field, then `file` last); the signed policy limits size to 10 MB and fixes type, key and encryption.
- `PATCH /doctors/me`: changing `displayName` or `specializationSlugs` on a VERIFIED profile returns `409 REVERIFICATION_REQUIRED` unless `confirmReverification: true` is sent; confirming moves the profile to SUBMITTED and out of public search.
- `POST /admin/*/review` with `action: approve` requires `notes` of at least 20 characters describing what was verified.
- `DELETE` of a branch, a branch-doctor link or a doctor member returns `409 HAS_UPCOMING_APPOINTMENTS` (with `details.upcoming`) while future active appointments exist.
- The admin organization packet now includes `history`.


## Phase 4 endpoints: availability and appointments

### Availability
| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | /availability/doctors/{doctorId}/slots?date=&days=&clinicId=&mode= | public | Real open slots (`days` 1-14). Booked, held, on-leave and lead-time slots are excluded; a lapsed hold counts as free |
| GET/POST | /availability/doctors/{doctorId}/rules | doctor; org owner/admin for their own branches | Weekly windows (`startTime`/`endTime` HH:MM in the clinic's timezone, `slotMinutes` 5-120, `mode`). Overlapping windows are refused (409 `SCHEDULE_OVERLAP`) |
| PATCH/DELETE | /availability/doctors/{doctorId}/rules/{ruleId} | same | Edit/remove a window. **Never cancels existing appointments** |
| GET | /availability/doctors/{doctorId}/leave | doctor | Upcoming leave |
| POST | /availability/doctors/{doctorId}/leave | doctor | Add leave. If active appointments fall inside: 409 `SCHEDULE_CONFLICT` with `details.conflicts`, unless `cancelConflicting: true`, which cancels them (provider-initiated, never "late", refund-eligible). A consultation already under way blocks leave (409 `APPOINTMENT_IN_PROGRESS`) |
| DELETE | /availability/doctors/{doctorId}/leave/{exceptionId} | doctor | Remove leave |

### Appointments
| Method | Path | Who | Purpose |
|---|---|---|---|
| POST | /appointments | PATIENT | Book. **Requires `Idempotency-Key`.** Body: `doctorId, clinicId, startsAt, mode, paymentMode, dependentId?, reason?`. The price comes from the server |
| GET | /appointments | any participant role | List, scoped to the caller. Staff must pass `organizationId`. Filters: `status` (comma list), `from`, `to`, `clinicId`, `doctorId`; paginated, newest first |
| GET | /appointments/{id} | patient, assigned doctor, org staff | Detail (404 for everyone else) |
| POST | /appointments/{id}/cancel | patient, doctor, staff | Idempotent. Patient cancellations inside `CANCEL_FREE_HOURS` are flagged `cancelledLate` |
| POST | /appointments/{id}/reschedule | patient, doctor, staff | **Requires `Idempotency-Key`.** Same doctor; optional other `clinicId` |
| POST | /appointments/{id}/approve, /reject | doctor, staff | Answer a booking request (`reject` needs `reason`) |
| POST | /appointments/{id}/check-in | doctor, staff | From 2 h before to 30 min after the end |
| POST | /appointments/{id}/start, /complete | doctor only | Clinical steps |
| POST | /appointments/{id}/no-show | doctor, staff | Only after the start time |

There is deliberately **no endpoint that marks an appointment paid or sets its status**. Payment is applied server-side by `AppointmentsService.confirmPayment()`, called from the (Phase 5) webhook handler.

### Booking outcomes
| Booking | Payment | First status | Slot hold |
|---|---|---|---|
| doctor `INSTANT` | `PAY_AT_CLINIC`, or fee 0 | `CONFIRMED` | confirmed |
| doctor `INSTANT` | `ONLINE`, fee > 0 | `PENDING_PAYMENT` | `HOLD_MINUTES` (10) |
| doctor `REQUEST` | `PAY_AT_CLINIC`, or fee 0 | `PENDING_APPROVAL` | `APPROVAL_WINDOW_HOURS` (24) |
| doctor `REQUEST` | `ONLINE`, fee > 0 | `PENDING_PAYMENT`, then `PENDING_APPROVAL` once paid | 10 min, then 24 h |

Online consultations must be prepaid. `PAY_AT_CLINIC` requires the doctor's `payAtClinicEnabled`.

### Errors worth handling in clients
`SLOT_UNAVAILABLE` (taken; choose another) · `SLOT_NOT_OFFERED` (not on the schedule / too soon / too far) · `ALREADY_BOOKED_AT_THAT_TIME` (the patient or dependent has an overlapping appointment) · `TOO_MANY_HOLDS` / `TOO_MANY_REQUESTS` (429, anti-hoarding) · `IDEMPOTENCY_KEY_REUSED` (422) · `REQUEST_IN_PROGRESS` (retry shortly) · `STATE_CHANGED` (someone else just changed it; refresh) · `INVALID_TRANSITION` · `APPROVAL_WINDOW_EXPIRED` · `TOO_LATE` · `TOO_LATE_TO_RESCHEDULE` · `RESCHEDULE_LIMIT` · `MODE_NOT_OFFERED` · `PAY_AT_CLINIC_UNAVAILABLE`. A replayed idempotent request returns the original body with status 200 and header `Idempotent-Replayed: true`.

### Other contract changes
- Search `date`: now means a **genuinely open slot** exists that day (same rules as the slot listing; a test keeps both in agreement). The hit field is `hasOpenSlotOnRequestedDate` (was `hasScheduleOnRequestedDate`).
- Doctor profile accepts `payAtClinicEnabled` (default true).
- Credentials: `POST /doctors/me/credentials` verifies the uploaded object exists, is a real PDF/JPEG/PNG (by content) and passes a malware scan; otherwise `422 UPLOAD_NOT_FOUND` / `UPLOAD_REJECTED`. Responses include `scanStatus` (`PENDING|CLEAN|INFECTED|ERROR`). `POST /doctors/me/credentials/{id}/rescan` retries after a scanner outage. Submission requires a registration with `scanStatus: CLEAN`; reviewers only receive download links for `CLEAN` files.
- Malformed ids in any path now return 404 instead of 500 (this fixed a latent bug in the Phase 2 routes).
- Admin suspension of a doctor or organization returns `affectedAppointments`: upcoming active bookings that were **left in place**.


## Phase 5 endpoints: payments, refunds, webhooks

All amounts are integer paise. A client never supplies an amount or a payment state.

| Method and path | Who | Purpose |
|---|---|---|
| `POST /payments/orders` `{appointmentId}` | patient (`payment:pay:own`) | Create the gateway order for a booking in `PENDING_PAYMENT`. The amount is the fee stored on the appointment. Repeating the call returns the same order (one order per appointment, serialized by a lock). Returns `{paymentId, orderId, keyId, amountPaise, currency, holdExpiresAt}`; `keyId` is the public gateway key, never a secret. |
| `POST /payments/verify` `{orderId, paymentId, signature}` | patient | Checkout callback. Verifies the signature, then **reads the payment from the gateway** (status, order, amount, currency) before applying anything. Returns the payment state plus `result` (`APPLIED`, `PENDING`, `FAILED`). |
| `GET /payments/appointments/{appointmentId}` | owning patient | Payment and refund state of one appointment. |
| `POST /webhooks/razorpay` | the gateway, no session | Authenticity is `X-Razorpay-Signature` (HMAC-SHA256 over the raw body, webhook secret). `X-Razorpay-Event-Id` deduplicates. Always 200 once handled or ignored; 400 for a bad signature; 500 only when we want the gateway to retry. |
| `GET /admin/refunds?status=` | platform admin (`payment:read:any`, MFA) | Refund list; `FAILED` ones need attention. |
| `POST /admin/refunds/{id}/retry` | platform admin (`payment:refund`, MFA) | Re-queue a `FAILED` refund. The gateway's own refund list is consulted first, so this cannot refund twice. |

### Errors added
`PAYMENT_NOT_REQUIRED` (409, pay-at-clinic or free), `NOT_PAYABLE` (409, booking not awaiting payment), `HOLD_EXPIRED` (409), `PAYMENT_GATEWAY_UNAVAILABLE` (503, the slot stays held), `INVALID_SIGNATURE` (400), `PAYMENT_MISMATCH` (422, gateway payment does not match our order or amount), `NOT_RETRYABLE` (409).

### Appointment cancellation semantics (changed in Phase 5)
`cancelledLate` is now set only when a **patient cancels a CONFIRMED visit** inside the free window. Withdrawing a request the doctor has not accepted yet, or abandoning an unpaid hold, is never late.

### Webhook handling rules
- Signature is verified over the exact raw bytes before anything is parsed. The JSON parser is skipped for `/webhooks/*`.
- Only ids, amounts and statuses are stored (`PaymentWebhookEvent.payload`). Payer email, phone and card data in the gateway payload are dropped.
- Event types: `payment.authorized|captured|failed` and `order.paid` all go through the same `settle()` path; `refund.created|processed|failed` update the matching refund (matched by gateway id, or by our receipt when the id was never saved). Everything else is recorded and acknowledged.
- A payment that does not match its order or amount is recorded, audited, **acknowledged and never applied** (retrying cannot fix it).

## Phase 6 additions

### Endpoints added or changed
| Change | Detail |
|---|---|
| `GET/POST /users/me/dependents`, `PATCH/DELETE /users/me/dependents/{id}` | Family members, patients only. Max 10. Another patient's id is a 404. Removal is a soft delete and is refused (409 `HAS_UPCOMING_APPOINTMENTS`) while an active appointment exists |
| `GET /payments/earnings` | The doctor's settlement ledger (gross, commission, net per paid visit). No patient identity. Doctors only |
| `GET /admin/overview` | Counts of work waiting for a human and signs of stuck background work. Platform admin, MFA. No personal data |
| `POST /payments/dev/simulate` | **Development only.** Mounted only when the gateway is the mock (refused in production by `loadConfig`). Plays the customer for a mock order; confirmation still happens only through `/payments/verify` |
| Appointment DTO | Patients now receive `bookedFor` (the family member, or null) |
| Public doctor profile | Now includes `payAtClinicEnabled` so the booking form never offers a method the doctor refuses |
| `POST /organizations/invites/accept-new` | Now returns the invited `email` so the browser can sign the new user in; still creates no session |
| `/doctors/{id}`, `/clinics/{id}` | A malformed id is a plain 404 for everyone (it used to ask signed-out visitors to sign in) |
| Online consultations | New switch `ONLINE_CONSULTS_ENABLED` (default **false**). While off: booking an online visit is refused (409 `MODE_NOT_OFFERED`), online slots are not listed, and search and profiles do not advertise online visits |

## Web application: as built (Phase 6)
**Stack.** Next.js 16 App Router, React 19, Tailwind 4, TanStack Query, react-hook-form with Zod. Every dashboard page is a client component that calls the real API through the same-origin `/api/v1` proxy, so the HTTP-only auth cookies are first-party and no token is ever readable by JavaScript. The API remains the only authority: the web app hides what a role cannot do, the server refuses it anyway (tested in a browser).

**Routes (21).** Public: `/`, `/doctors`, `/doctors/[id]` (profile, real open slots, booking). Auth: `/login` (patients by mobile code; doctors, staff and admins by email, password and two-step code), `/register`, `/forgot`, `/accept-invite`, `/account`, `/account/security` (two-step setup with QR, recovery codes). Patient: `/appointments`, `/appointments/[id]` (pay, cancel with refund explanation, reschedule), `/family`. Doctor: `/doctor`, `/doctor/schedule`, `/doctor/profile` (onboarding, locations, documents, submit), `/doctor/earnings`. Organization: `/org`, `/org/[orgId]` (appointments, branches, doctors, team and invitations). Admin: `/admin` (operations), `/admin/verifications`, `/admin/verifications/[kind]/[id]` (review), `/admin/refunds`, `/admin/audit`.

**Booking and payment in the browser.** The browser sends only ids and the chosen slot; fee, mode and availability are decided by the server. One idempotency key per booking intent (a double click or retry returns the same booking). Payment: `POST /payments/orders` returns the server's order; Razorpay Checkout is opened with it (script loaded on demand); the result is relayed to `POST /payments/verify`, which checks the signature and reads the payment from the gateway. If confirmation is not instant the page keeps asking the server. With the mock gateway the same path runs with a test button instead of Checkout.

**Language.** English and Hindi for every patient-facing screen and the shared navigation; the compiler requires every key in both, and a test checks placeholders match. Doctor, organization and admin screens are English only.

**Accessibility.** Labelled fields with hint and error wired to the control, native `<dialog>` (focus trapped, Escape closes), keyboard-operable tabs with roles, skip link, live regions for results and toasts, focus-visible outlines, Tailwind colours checked by axe for AA contrast. Mobile first: tested at 375 px with no sideways scrolling and no control under 24 px.

**Errors.** Known API error codes become plain sentences in the user's language; server faults never show internals; a privileged account without two-step verification is sent to set it up instead of seeing errors.



## Phase 10 endpoints: reviews, notifications, support, account administration, visit summaries
Same envelope and conventions as above. The authoritative list (with request schemas) is `GET /api/v1/openapi.json`; a test fails if a route and the document disagree. New error codes: `NOT_COMPLETED`, `REVIEW_WINDOW_CLOSED`, `ALREADY_REVIEWED`, `EDIT_WINDOW_CLOSED`, `REVIEW_HIDDEN` (reviews); `NOT_WRITABLE`, `LOCKED`, `NO_DRAFT`, `EMPTY_PRESCRIPTION` (visit summaries); `TOO_MANY_OPEN`, `CLOSED` (support); `CANNOT_SUSPEND_SELF`, `CANNOT_SUSPEND_ADMIN`, `ALREADY_SUSPENDED`, `NOT_SUSPENDED` (accounts).

| Method and path | Who | What |
|---|---|---|
| `GET/POST/PATCH/DELETE /appointments/{id}/review` | patient who booked | the review of one completed visit; GET also says whether they can write or edit one |
| `GET /reviews/mine` | doctor | published reviews, average and breakdown, no reviewer identity |
| `POST /reviews/{id}/report` | doctor | ask a moderator to look at a review |
| `GET /admin/reviews`, `POST /admin/reviews/{id}/hide`, `POST /admin/reviews/{id}/publish` | `review:moderate` (platform admin) | moderation queue; hide with a reason; restore or dismiss a report |
| `GET /appointments/{id}/prescription` | the doctor (drafts and private notes) or the patient (issued only) | the visit summary; `Cache-Control: no-store` |
| `PUT /appointments/{id}/prescription`, `POST /appointments/{id}/prescription/issue` | the treating doctor | save a draft or a 24-hour correction; issue to the patient (idempotent) |
| `GET /prescriptions` | patient | their issued visit summaries |
| `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all`, `POST /notifications/{id}/read` | any signed-in user | the in-app inbox (`meta.unread` is the unread total) |
| `GET/PUT /notifications/preferences` | any signed-in user | email, SMS, reminders |
| `POST/GET /support/complaints`, `GET /support/complaints/{id}`, `POST /support/complaints/{id}/messages` | patient, doctor, organization staff | file and follow a support request |
| `GET /admin/complaints`, `GET/PATCH /admin/complaints/{id}`, `POST /admin/complaints/{id}/messages` | `complaint:handle` (support agent, platform admin) | the queue; reply or internal note; assign and set status |
| `GET /admin/users`, `GET /admin/users/{id}` | `user:read:any` (support agent, platform admin) | search and view accounts (audited, no health information) |
| `POST /admin/users/{id}/suspend`, `POST /admin/users/{id}/reinstate` | `user:manage:any` (platform admin) | suspend (reason required) or reinstate |

Changes to existing contracts: `GET /admin/overview` adds `awaitingReview.reportedReviews` and `awaitingReview.supportRequests`. `NotificationChannel` gains `IN_APP`. Email and SMS rows are unchanged; tests that count delivery rows must exclude `IN_APP`.

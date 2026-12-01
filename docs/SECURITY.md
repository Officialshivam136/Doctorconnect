# Security & Privacy

Health data is treated as highly sensitive. This document records controls and their implementation status. **Status is updated per phase; nothing is claimed as implemented until tested.**

| Control | Design | Status |
|---|---|---|
| Password hashing | Argon2id | Implemented + tested |
| OTP | 6-digit, hashed at rest, 5-min TTL, 5 attempts, rate-limited | Implemented + tested |
| Sessions | Short access JWT + rotating hashed refresh tokens with reuse detection | Implemented + tested |
| Web cookies | HTTP-only, Secure, SameSite=Lax/Strict, CSRF double-submit for cookie auth | Implemented + tested (API) |
| RBAC | Granular permissions + resource scope policy | Implemented + tested |
| Privileged MFA | TOTP required for PLATFORM_ADMIN / SUPPORT_AGENT / org admins | Implemented + tested: TOTP enrol/verify, enforced on privileged permissions. Recovery codes + replay protection: open |
| Rate limiting | Per-IP limiter is in-memory (Redis store before multi-instance); OTP per-target limit is DB-backed | Partial |
| Secure headers | helmet | Implemented + tested |
| Input validation | Zod on every route | Implemented + tested |
| Log redaction | pino redact for auth headers, tokens, OTPs | Implemented + tested |
| Audit log | AuditLog is write-only through the API (no update/delete endpoints); DB-level immutability (revoked UPDATE/DELETE grants) is open | Infra implemented + tested; per-module events added as modules land |
| Tenant isolation | Org-scoped queries; non-members get 404 | Implemented + tested (13 cross-tenant attempts) |
| Medical records | Consent-gated, access logged, minimal DTOs, signed URLs | Phase 4+ |
| Encryption | TLS in transit; DB/S3 encryption at rest (SSE-KMS); no raw card data ever stored | Deployment |
| Backups | PITR + tested restore | Phase 9 |
| Provider verification | Admin-only transitions, confirm + reason, audited, credential access audited | Implemented + tested |
| Credential documents | Private storage, namespaced keys, signed URLs | Logic tested with mock storage; S3 adapter NOT implemented |
| Staff invites | Hashed single-use tokens, 7-day expiry, delivered out-of-band | Implemented + tested |

## Privacy (DPDP Act 2023 / Rules)
Design intent: purpose-limited collection, explicit consent capture & revocation (`PatientConsent`), access logging, retention & erasure workflow, breach-response runbook, children's data (dependents) under guardian consent. Commencement dates are phased — **legal counsel must confirm applicable obligations before launch.**

## Explicit non-claims
No ABDM certification, no government verification claims, no Aadhaar/ABHA storage. An `abdm` integration boundary is reserved for the future.

## Secrets
Only via environment variables; `.env.example` documents them; `.env` is git-ignored.

## Status updates (resolution pass)
| Control | Status |
|---|---|
| TOTP replay protection | Implemented + tested |
| MFA recovery codes | Implemented + tested (hashed, single-use) |
| Credential storage (S3) | Adapter implemented; signed policy enforces size, type and KMS; offline-tested; **never run against a bucket; no malware scanning** |
| Mock storage, console senders, in-memory rate limits in production | Refused at startup (tested) |
| Shared rate limiting | Redis store wired; **unverified against live Redis** |
| Error monitoring | Wired; collects no bodies, headers, cookies or query strings; **unverified against live Sentry** |
| Invite tokens in email | Fragment-only links (never sent to servers or in Referer) |
| Image build | `.dockerignore` excludes `.env`, `node_modules`, `.git` (tested); the image build has never been executed |
| Provider re-verification | Identity edits on verified profiles trigger review |
| Reviewer accountability | Approvals require a recorded 20+ character note; history kept for doctors and organizations |


## Status updates (Phase 4)
| Control | Status |
|---|---|
| Appointment access control | Participants only (patient, assigned doctor, staff of the clinic's organization); everyone else gets 404 on read and every action. Tested for patient, doctor, other-org staff, support agent and platform admin |
| Minimum necessary disclosure | Role-scoped DTOs: receptionists never see the visit reason; doctors never see patient email/phone; no internal user ids in any response. Tested |
| Idempotency and replay | Booking/reschedule keyed per user; same key with a different body is refused |
| Anti-abuse | Per-patient cap on unpaid holds and unanswered requests (race-safe); per-IP rate limit on appointment routes |
| Payment integrity | No endpoint can mark an appointment paid or change its status; payment is applied only by server code. Late/orphan payments are classified for refund |
| Credential uploads | Existence, real content type (magic bytes), malware scan, quarantine on failure; reviewers receive links only for scanned-clean files. ClamAV protocol tested against a fake server; **never run against real ClamAV**. Scanner outage is never treated as clean |
| Database self-check | API refuses to start without the booking constraints, required extensions, UTF-8 and (in production) a real locale |
| Notifications | Outbox payloads contain ids and times only (tested); delivery not yet implemented (Phase 5) |
| Visit reason | Stored as plain text in the database (protected by database/disk encryption, not application-level encryption). Decide whether field-level encryption is required |
| Audit | Every transition, booking, reschedule, leave and credential scan outcome is recorded |


## Status updates (Phase 5)
| Control | Status |
|---|---|
| A client cannot mark a booking paid | The only paths are the checkout callback (HMAC signature **and** a read of the payment from the gateway) and the signed webhook (same read). No endpoint accepts a status or an amount. Tested, including forged signatures, a payment for another order, and a wrong amount |
| Webhook authenticity | HMAC-SHA256 over the raw bytes with a webhook secret that must differ from the API secret (refused at startup otherwise); constant-time comparison; malformed signatures are false, never exceptions |
| Webhook replay and duplicates | Unique `(provider, eventId)`; processed events are acknowledged without work; different events about the same payment are applied once |
| Payer personal data | Payer email, phone and card details in gateway payloads are dropped before storage (tested) |
| Money integrity | Integer paise throughout; one captured payment per appointment (DB index); one refund per trigger (DB index); refunds capped under a row lock; the gateway total is checked against ours in tests |
| Refund safety | Exclusive claim, attempt counting at claim time and gateway-list adoption prevent a duplicate payout after a timeout or a crashed worker. Mutation-checked (see QA plan) |
| Secrets | Gateway keys only from environment; never logged or placed in error text, URLs or responses (tested for the adapter); `keyId` is the only gateway value sent to clients |
| Production guards | Mock gateway refused; Razorpay requires all three secrets; jobs cannot be switched off; webhook secret must differ from the key secret |
| Notification privacy | No visit reason, diagnosis or specialization anywhere in notifications or outbox payloads (tested end to end). SMS carries only a time or an amount, with no doctor, clinic or patient name |
| Notification delivery | At-most-one row per event, recipient and channel; delivery claims with `SKIP LOCKED`; errors stored with emails and phone numbers scrubbed; suspended or deleted recipients are never contacted |
| Admin refund tools | Platform admin only, MFA enforced, every retry audited |
| Not verified | Razorpay API behaviour (never called), MSG91 flow SMS (never sent), SES, BullMQ against Redis. All are covered only by fakes |


## Status updates (Phase 6)
| Control | Status |
|---|---|
| Session handling in the browser | HTTP-only, same-site cookies through a same-origin proxy; no token is ever visible to JavaScript or placed in storage; CSRF double-submit header on every request; refresh is attempted once and never for the sign-in endpoints |
| Role gating | The web app hides what a role cannot do and says so plainly; the API independently refuses (patient hitting admin endpoints gets 403, tested in a browser). Gating in the browser is a convenience, never the control |
| Privileged accounts | Admins and clinic or hospital administrators cannot use their pages until two-step verification is set up; skipping the setup page by typing an address sends them back (tested with real TOTP codes) |
| Open redirects | `?next=` accepts only same-site relative paths; `//evil.test`, backslash tricks and `javascript:` are ignored (unit and browser tested) |
| Invitation tokens | Delivered in the URL fragment, removed from the address bar on arrival, single use; the accept-new response returns only the invited address and creates no session |
| Visit reason | Encrypted at rest (AES-256-GCM, `DATA_ENC_KEY` or `MFA_ENC_KEY`); shown only to the patient and the treating doctor; front desk and the shared appointment card never show it; never in saved idempotent replies, audit, outbox or notifications (tested). No key rotation yet |
| Money in the browser | The browser never sends an amount or a payment state; it relays the checkout result and the server checks the signature and reads the payment from the gateway (tested) |
| Test-only surfaces | `/payments/dev/simulate` exists only with the mock gateway and is refused in production by configuration (tested for absence with a real gateway); the end-to-end control routes live only in a script that is not part of the API |
| Online consultations | Cannot be booked, listed or advertised until `ONLINE_CONSULTS_ENABLED` is turned on; production refuses to turn it on with the mock video provider |
| Video rooms | Private, two people, unguessable name with no patient data in it; entry only with a personal token issued to the patient or the doctor on that appointment (others get 404), expiring when the visit window closes; a patient gets no token until the doctor is in; join responses are never cached and tokens are never logged (tested) |
| Error messages | Known failures become plain sentences; server faults show a generic message, never internals (tested) |
| Not done | A Content-Security-Policy header (the app currently sets nosniff, frame denial and referrer policy; a CSP must allow Razorpay's checkout origin and was not designed or tested), subresource integrity for the checkout script, and a penetration test |


## Status updates (Phase 7)
| Control | Status |
|---|---|
| Session storage | Tokens only in Keystore/Keychain-backed secure storage; never in preferences, files or logs; Android backup disabled; cleared on sign-out and on a refused refresh |
| Transport | Release builds refuse to start without an https API address (tested); Android release manifest disallows cleartext; only debug builds may use plain http to a local server |
| Token theft | Refresh tokens rotate; a replayed one ends the whole session server-side (tested against the real API) and the app returns to sign-in. Refresh is single-flight so the app never replays its own token |
| Payments | The app never sends an amount or a payment state; the test gateway is unreachable in release builds; verification result comes from the server |
| Privacy | The visit reason is shown only on the patient's own appointment; family members are visible only to their owner (tested); no analytics or advertising SDKs; no contact or location permissions requested |
| Errors | Known failures become plain sentences in the person's language; server faults never show internals (tested) |
| Not done | Certificate pinning, root/jailbreak detection, app lock or biometrics, screenshot blocking on payment screens, crash reporting, and any third-party security review of the app |


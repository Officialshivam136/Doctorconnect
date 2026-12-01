# Launch readiness review

Written at the end of Phase 9 (2026-11-24). **Verdict: not ready to launch to the public.** The software is built and heavily tested against fakes and a real local database, but almost everything that touches the outside world has never been run, and several legal and product decisions are open. The list below is the work between "builds and passes its tests" and "real patients can use it".

## What was verified in this environment
| Check | Result |
|---|---|
| API tests (real PostgreSQL, embedded) | all pass (see the QA plan for counts); 1 test is CI-only (PostGIS) |
| API type check, architecture rules | type check clean; the dependency-rule tool could not run (it does not support the installed TypeScript 7) |
| Web: type check, 54 component and unit tests, production build | pass |
| Web: 20 browser end-to-end tests (real browser, real API, real database), accessibility scans | pass (Chromium on Windows only) |
| Mobile: analyzer, 100 unit and widget tests, 20 contract tests against the real API | pass |
| Dependency audit | production dependencies: no known vulnerabilities. Two high advisories in Prisma's command-line configuration tooling (`deepmerge-ts`, `effect`); build-time only, not in the request path; update Prisma when a fixed release exists |
| Secret scan of the repository | nothing found; `.env` files are git-ignored |
| Mutation checks (break a safeguard, a test must fail) | done for payments (Phase 5) and the video waiting room (Phase 8) |
| Money, double booking, access control | covered by concurrency and authorization tests (twenty simultaneous bookers for one slot yields exactly one; strangers get 404) |

## Blockers: must be done before real users
1. **Every external integration is unverified.** Razorpay (checkout, capture, refund, webhook), MSG91 (OTP and DLT-approved templates), SES, S3 uploads, ClamAV, Redis/BullMQ, PostGIS, Sentry, Daily video. Each has only been exercised against fakes. Run each once in its sandbox, in this order of risk: Razorpay, MSG91, S3 plus ClamAV, Daily, SES.
2. **The mobile app has never run on a phone** (no Android SDK or Mac here). Includes the native payment sheet, secure token storage, and the join-video hand-off.
3. **The Docker image and the GitHub Actions workflow have never run.** The web app has no container or hosting configuration. `docs/DEPLOYMENT.md` has never been executed.
4. **Legal and compliance (needs a lawyer, not code):** privacy policy and terms; consent wording; the Digital Personal Data Protection Act obligations (notice, consent, retention, deletion, breach reporting); telemedicine rules (NMC guidelines on identity, consent, prescriptions) before video is switched on; payment and refund terms; GST and invoices; app-store data-safety answers.
5. **Product decisions.** Decided and built on 2026-11-24: the patient decides a provider-proposed reschedule (decline means a full refund); the visit reason is encrypted; suspended providers cannot be booked. **Still open:** no-show restrictions (none today), what to do with appointments already held with a provider who is later suspended (manual today), and confirming the 50% late-cancel refund, 0% no-show refund and 0% commission defaults. Also needed before launch: a key-management and rotation plan for `DATA_ENC_KEY`.
6. **Hindi has not been reviewed by a native speaker** (payment, refund and consent wording especially); doctor, organization, admin and support screens are English only. Notification and inbox messages are English only for every user.
6a. **Visit summaries are not legal e-prescriptions (added 2026-12-01).** Doctors can now write and issue a visit summary with medicines. There is no doctor signature, no enforced registration number and none of the NMC telemedicine rules (identity, consent, drug restrictions). Have it reviewed before online visits go live or the product calls it a prescription. `DATA_ENC_KEY` now also protects these summaries and support messages, so losing or rotating it badly would make them unreadable: write the key plan first.
6b. **Reviews are published immediately and moderated afterwards (decision made 2026-12-01).** Someone must own the moderation queue (`/admin/reviews`) and the support queue (`/admin/support`) from day one, and there is no alert when either gets a new item (the admin overview shows counts only). Create the first support-agent accounts with MFA before launch; they are not self-service.
7. **Content-Security-Policy is in place but unverified against a real Razorpay checkout.** It is enforced, passes the 20 browser tests and a unit test, and allows Razorpay's documented origins. It still permits inline scripts (Next.js emits them; a nonce-based policy is a later hardening), and the document-storage bucket must be named in `CSP_CONNECT_EXTRA` or browser uploads will be blocked.
8. **Application id and app name** for the stores (`com.doctorconnect.doctorconnect` is permanent once published), signing keys, icon and splash screen, store listings.

## Should do soon after, or before launch if time allows
- Push notifications and deep links (SMS and email only today); a reminder before video visits.
- An embedded video call instead of a browser hand-off; a waiting-room heartbeat; a video no-show rule.
- Doctor payouts, GST invoices, a support console and complaints, review submission, notification preferences.
- App lock, certificate pinning, crash reporting on mobile; upgrade Flutter (3.16.5 and Dart 3.2 are old).
- Real-device accessibility testing (TalkBack, VoiceOver), real-user usability review, browsers other than Chromium.
- Staging environment, backup-restore drill, load test against production-like infrastructure (earlier measurements were one machine with a mock gateway), alerting on stuck jobs and failed refunds.
- Two test-only timing sensitivities are noted in the plan (a midnight-IST date test, one fixed outbox timing test); neither is a product bug.

## Rollout suggestion
Staging with all sandbox integrations, then a closed pilot in Noida with a handful of verified doctors, **in-person booking only** (`ONLINE_CONSULTS_ENABLED=false`), pay-at-clinic and online payment after Razorpay is verified; turn on video only after the Daily test call and the telemedicine review.

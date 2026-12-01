# Deployment runbook

**Status: written, never executed.** No Docker, no cloud account and no production environment existed while this was built. Every step below is derived from the code and configuration, and none has been rehearsed. Do the first deployment to a staging environment, and treat anything that surprises you as a bug in this document.

## What runs
| Part | How | Notes |
|---|---|---|
| API | `infra/api.Dockerfile` (Node 24), port 4000, `node dist/server.js` | Stateless; run 2 or more instances. Never built into an image yet. |
| Web | `infra/web.Dockerfile` (never built: no Docker here) or Next.js directly (`pnpm --filter @doctorconnect/web build`, then `next start -p 3000`) | The web app proxies `/api/v1` to the API; the target (`API_ORIGIN`) is baked in **at build time**. Build with `NODE_ENV` unset or `production` (a `development` value fails the build). Set `CSP_CONNECT_EXTRA` to the document bucket's https origin. |
| Database | PostgreSQL 16 with `btree_gist`; PostGIS optional | The booking guarantee depends on the exclusion constraint; the API refuses to start without it. |
| Redis | Required in production | Shared rate limits (and BullMQ if `JOBS_DRIVER=bullmq`). |
| Mobile | Flutter app | Never run on a device. Not part of server deployment. |

## Before the first deploy (all required; `loadConfig` refuses to start otherwise)
- `NODE_ENV=production`, `COOKIE_SECURE=true`, `APP_BASE_URL` and every `CORS_ORIGINS` entry are `https://`.
- Three distinct secrets, 32+ characters each: `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `MFA_ENC_KEY` (`openssl rand -base64 48`). Rotating `MFA_ENC_KEY` invalidates stored MFA secrets.
- Real providers, no console or mock: `SMS_PROVIDER=msg91`, `EMAIL_PROVIDER=ses`, `STORAGE_PROVIDER=s3`, `SCANNER_PROVIDER=clamav`, `PAYMENT_PROVIDER=razorpay`.
- `REDIS_URL` set; `JOBS_DRIVER` is `interval` or `bullmq` (never `off`).
- `RAZORPAY_WEBHOOK_SECRET` different from `RAZORPAY_KEY_SECRET`.
- Online consultations stay `ONLINE_CONSULTS_ENABLED=false` until `VIDEO_PROVIDER=daily` with `DAILY_API_KEY` and `DAILY_DOMAIN` and a real two-device test call has succeeded.
- `SENTRY_DSN` set so errors are seen.

## Order of operations
1. Back up the database (or confirm point-in-time recovery is on).
2. `pnpm --filter @doctorconnect/api db:migrate` (`prisma migrate deploy`) from the deploy pipeline, never at container start. Migrations so far are additive; the Phase 8 change added **no** migration.
3. Roll the API one instance at a time. Check `/healthz` (liveness), `/readyz` (database reachable) and the startup log: a database check fails the boot loudly if a safety constraint, encoding or extension is missing.
4. Roll the web app.
5. Smoke test (below).

## Smoke test after each deploy
- Sign in by OTP as a test patient; search; open a doctor; see slots.
- Book an in-person pay-at-clinic slot, then cancel it.
- With Razorpay **test** keys on staging: pay, see the booking confirm, cancel, see the refund move to processed.
- Sign in as a doctor; see "Today".
- Check `/api/v1/openapi.json` loads; check the error tracker received a deliberately thrown test error.

## Rollback
- API and web: redeploy the previous image or build. Because migrations are additive, the previous version runs on the new schema.
- A migration that must be undone needs a hand-written reverse migration; none exist. Restore from backup only as a last resort, and note that payments and refunds made since the backup would be lost from the database while existing at the gateway.

## Webhooks and jobs
- Razorpay webhook URL: `POST https://<api-host>/api/v1/webhooks/razorpay`. Register it with the secret in `RAZORPAY_WEBHOOK_SECRET`. The webhook is how a payment is still recognised when the customer closes the browser.
- Background jobs (hold expiry, payment application, refunds, notification delivery) run in every API instance with `JOBS_DRIVER=interval`; all are claim-safe so several instances can run them. Alert if the oldest unsent outbox event or the oldest unapplied captured payment is more than a few minutes old (`GET /api/v1/admin/overview` reports signs of stuck background jobs).

## Not covered here
Infrastructure as code, a staging environment, TLS and DNS, WAF, log shipping, backup restore drills, autoscaling, and the domain-specific compliance items in `docs/LAUNCH_READINESS.md`.

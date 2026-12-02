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


## Public demo on Render (not production)
**Status: deployed and verified** at https://doctorconnect-demo.onrender.com on 2026-12-02: all five sample roles sign in, a real booking is confirmed and its notification arrives, the admin and support screens work, and the proxy setting was measured from the real request chain (`TRUST_PROXY_HOPS=6`). The first deploy also found and fixed two problems that no local test could: the start command was passed through without its quoting, and the proxy-hop bound in the configuration was too low for Render's six-hop chain.

Step-by-step instructions for someone setting this up for the first time: [`RENDER_SETUP.md`](RENDER_SETUP.md).

`render.yaml` in the repository root is a Render Blueprint for a **demo**: sample data, shared sample accounts, simulated payments, no real messages. It is validated against Render's published Blueprint schema, and its start-up path (apply migrations to an empty database, create the sample data, start the API, start the web app against it) was rehearsed locally and driven with a real browser. **It has not been run on Render itself, and the Docker images have never been built** (Docker was not available), so expect to fix small things on the first deploy.

**Steps**
1. Open `https://render.com/deploy?repo=https://github.com/Officialshivam136/Doctorconnect` (or Render dashboard, New, Blueprint, pick the repository), sign in, press *Apply*.
2. Render creates `doctorconnect-demo-db` (PostgreSQL), `doctorconnect-demo-api` and `doctorconnect-demo` (web), and builds both Docker images. The first build takes several minutes.
3. The API's start command applies all migrations, then starts. On an empty database `DEMO_MODE=true` creates the sample world once.
4. Open `https://doctorconnect-demo.onrender.com`, go to *Sign in*, and use *Try the demo*.

**If the names are taken.** Render gives each service the URL `https://<name>.onrender.com`. If `doctorconnect-demo` or `doctorconnect-demo-api` already exist on Render, pick other names and change them together: the two services' `name`, `APP_BASE_URL` and `CORS_ORIGINS` on the API, and `API_ORIGIN` on the web app. `API_ORIGIN` is baked into the web build (the web app proxies `/api/v1` to it), so changing it needs a rebuild.

**What the demo mode does** (`DEMO_MODE=true`, refused when `NODE_ENV=production`)
- Creates fictional doctors, a clinic organization, a patient with visits, an issued visit summary, notifications, ratings, a support request and a doctor waiting for verification.
- Publishes five shared sample accounts (`GET /api/v1/meta`) and lets the sign-in page offer one-click sign-in. Sessions for these accounts skip two-step set-up; they cannot enrol or change two-step verification and cannot be suspended.
- Shows a banner on every page.

**Why `NODE_ENV=development`.** Production mode refuses the mock payment gateway, console SMS and email, mock storage and the demo accounts, on purpose. A demo therefore runs in development mode. Sign-in codes for *new* accounts are only written to the API log, so visitors use the sample accounts.

**Free-plan behaviour.** Services sleep after 15 minutes without traffic and take about a minute to wake (the first page load may be slow, and the web app may show an error until the API is awake: reload). Background jobs do not run while the API sleeps. Render's free database is deleted after 30 days, and its free instance hours are shared across the workspace, so keeping both services awake all month would not fit. Free databases have no backups.

**Keeping it tidy.** Visitors share the data: bookings made by one visitor take slots from the next. Nothing resets automatically. To reset, delete the database and apply the Blueprint again (the sample world is recreated), or add a scheduled reset job.

**Not a launch path.** Moving to real patients needs the steps above this section, a paid database with backups, Redis, an India region, real providers and the legal review in `LAUNCH_READINESS.md`.


## Public demo on Vercel (live)
The demo at **https://doctorconnect-demo.vercel.app** runs as two Vercel projects and one Postgres database, all in one Vercel team, using the same `DEMO_MODE` as the Render Blueprint above.

| Piece | What | Where |
|---|---|---|
| Web app | Next.js, project `doctorconnect-demo`, root directory `apps/web` | `https://doctorconnect-demo.vercel.app` |
| API | Express as one serverless function, project `doctorconnect-demo-api`, root directory `apps/api` | `https://doctorconnect-demo-api.vercel.app` |
| Database | Prisma Postgres (free plan), resource `doctorconnect-demo-db`, connected to the API project | `DATABASE_URL` is set by the integration |

**How the API runs without a server.** `apps/api/src/vercel.ts` is the entry (`apps/api/api/index.js` re-exports it; `vercel.json` rewrites every path to it). There are no timers between requests, so background work is started by requests (`RequestDrivenJobs` in `src/platform/jobs.ts`): each request starts whichever jobs are due (at most once per 5 seconds per instance), and a write request schedules one more tick a few seconds later so what it queued is handled promptly. This is safe because every job is claim-safe. Consequence: with **no traffic at all**, nothing runs (a reminder due at 3 a.m. is sent when the next request arrives). That is acceptable for a demo and **not** for production, which needs a long-running worker.

**Configuration.** The API project has the variables in `.env.example` set to the demo values (`NODE_ENV=development`, `DEMO_MODE=true`, mock providers, `COOKIE_SECURE=true`, `APP_BASE_URL` and `CORS_ORIGINS` set to the web address) and three generated secrets. The web project has `API_ORIGIN` set to the API address; it is read at build time (the web app proxies `/api/v1` to it), so changing it needs a new deployment.

**Deploying again** (from the repository root, with the Vercel CLI signed in to the team that owns the projects):
```bash
export VERCEL_ORG_ID=<team id> VERCEL_PROJECT_ID=<API project id>
vercel deploy --prod --yes                 # API
export VERCEL_PROJECT_ID=<web project id>
vercel deploy --prod --yes                 # web app
```
The database was prepared once from a developer machine: `pnpm --filter @doctorconnect/api db:migrate` (13 migrations; the database supports the `btree_gist`, `pg_trgm` and `pgcrypto` extensions the schema needs) and `pnpm --filter @doctorconnect/api demo:seed` with the same secrets the API uses (the sample data contains encrypted fields). Seeding takes over a minute across the network, which is why it is not done at cold start; a cold start only checks whether the sample data exists. New migrations must be applied the same way before deploying code that needs them.

**Things worth knowing**
- `pnpm-workspace.yaml` approves the build scripts of the platform packages of `embedded-postgres` (used only by tests). Without it, `pnpm install --frozen-lockfile` fails on Linux (found when the first Vercel build failed; GitHub Actions would have failed the same way).
- Prisma's generator also builds the `rhel-openssl-3.0.x` engine, which is what Vercel runs.
- Vercel's Hobby plan is for non-commercial use. A showcase demo fits; a business should use a paid plan. This is **not a production setup**: sample data, shared public sample accounts, simulated payments, no real messages, rate limits kept per instance, and no Redis.
- Visitors share the data: bookings made by one take slots from the next. Nothing resets automatically; to reset, empty the database and run the seed again.

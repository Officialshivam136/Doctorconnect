<div align="center">

# DoctorConnect

**Find and book verified doctors in Noida, India.**<br>
Doctor discovery, appointment booking, online payments, video visits and the back-office to run it, as a web app, an API and a patient mobile app.

[![CI](https://github.com/Officialshivam136/Doctorconnect/actions/workflows/ci.yml/badge.svg)](https://github.com/Officialshivam136/Doctorconnect/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live%20demo-Render-46e3b7)](https://doctorconnect-demo.onrender.com)
[![Project site](https://img.shields.io/badge/project%20site-GitHub%20Pages-087e83)](https://officialshivam136.github.io/Doctorconnect/)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6)
![Node](https://img.shields.io/badge/Node-%E2%89%A5%2020-5fa04e)
![Status](https://img.shields.io/badge/status-pre--launch-orange)

</div>

**Try it now: <https://doctorconnect-demo.onrender.com>** (Render) or **<https://doctorconnect-demo.vercel.app>** (Vercel). Same sample data; sign in with one click as a patient, doctor, clinic administrator, support agent or platform admin. On Render's free plan the first page can take about a minute to wake.

![DoctorConnect: searching for a doctor](site/assets/doctor-search.png)

> **Project status: built and tested, not launched.** Every feature below is implemented and covered by automated tests that run against a real PostgreSQL database and a real browser. The integrations with outside services (payments, SMS, email, document storage, video) are written and unit-tested against fakes, but **have not been run against the live services**. See [Project status](#project-status-and-limitations) before relying on any of it, and [`docs/LAUNCH_READINESS.md`](docs/LAUNCH_READINESS.md) for the full list of what stands between this and real patients.
>
> This repository uses **fictional sample data only**. No real doctor, patient or clinic appears anywhere in it.

---

## Contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Deploy a public demo](#deploy-a-public-demo)
- [Configuration](#configuration)
- [Testing and quality gates](#testing-and-quality-gates)
- [API](#api)
- [Security and privacy](#security-and-privacy)
- [Documentation](#documentation)
- [Project status and limitations](#project-status-and-limitations)
- [Contributing](#contributing)
- [License](#license)

## What it does

### Finding your way around
- **How it works** (`/tour`): a step-by-step guide for each role (patient, doctor, clinic, support, admin), showing the problem each screen solves, with a button that opens the real screen (one click in the demo).
- **Speciality** (`/specializations`) and **clinic** pages, area shortcuts on the home page, and breadcrumbs that show where you are.

### For patients
- **Search** doctors by name, specialization, area, fee, visit type (in person or online) and the day they have an open slot. Results show only doctors our team has verified, and only real, unreserved times.
- **Book** in a minute: instant confirmation, or a request the doctor approves. Book for yourself or for a family member (up to ten).
- **Pay online** or at the clinic. Cancellations and doctor-initiated changes refund automatically under written rules; a provider who proposes a new time never moves your booking until you accept.
- **Video visits** with a server-enforced waiting room.
- **Visit summaries**: read, print or save as PDF the diagnosis, medicines and advice your doctor shared.
- **Reviews**: rate a completed visit. Your name is never shown.
- **Notification centre**: every SMS and email also lands in an in-app inbox; choose what you want by email, SMS and reminder.
- **Help**: raise a support request, optionally about one visit, and follow the replies.
- **Hindi and English** for every patient screen.

### For doctors
- Build a profile, upload registration documents (virus-scanned), add practice locations, and submit for review.
- Manage a weekly schedule and leave, with the system refusing a change that would silently break an existing booking.
- Approve or decline requests, check patients in, run the visit, mark no-shows, propose a new time.
- Write **visit notes**: a patient-visible summary and prescription, plus private notes only you can read. A correction window after issuing, then the record is fixed.
- See earnings (gross, commission, net per paid visit) and your **reviews**, and report an unfair one.

### For clinics and hospitals
- Register an organization, add branches, invite doctors and front-desk staff with role-limited access (receptionists never see medical information), and manage bookings across branches.

### For the platform team
- **Verification queue** for doctors and organizations, with signed, expiring document links, and an audit trail of every decision.
- **Operations dashboard**: work waiting for a person, and early warnings when refunds, background events or notifications are stuck.
- **Refund desk** with safe retries (the payment gateway is checked first, so a refund can never be paid twice).
- **Support queue** with replies and internal notes, **account search** with suspend and reinstate, **review moderation**, and a searchable **audit log**.

## Screenshots

Sample data. Taken from the real application by an automated script.

| | |
|:--|:--|
| ![Doctor profile with open times](site/assets/doctor-profile.png)<br>**Doctor profile and real open times** | ![Hindi interface](site/assets/patient-hindi.png)<br>**Hindi interface** |
| ![Visit summary](site/assets/visit-summary.png)<br>**Visit summary the patient can print** | ![Notification centre](site/assets/notifications.png)<br>**Notification centre** |
| ![Doctor writing visit notes](site/assets/doctor-visit-notes.png)<br>**Doctor writes visit notes** | ![Doctor dashboard](site/assets/doctor-dashboard.png)<br>**Doctor dashboard** |
| ![Operations dashboard](site/assets/admin-overview.png)<br>**Operations dashboard** | ![Support queue](site/assets/admin-support.png)<br>**Support queue** |

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W["Web app<br/>Next.js, React"]
    M["Patient mobile app<br/>Flutter"]
  end
  subgraph Server
    A["REST API<br/>Express, TypeScript"]
    J["Background jobs<br/>outbox relay, refunds,<br/>reminders, delivery"]
  end
  DB[("PostgreSQL<br/>PostGIS optional")]
  R[("Redis<br/>shared rate limits, queue")]
  W -- "/api/v1 (same origin, HTTP-only cookies)" --> A
  M -- "/api/v1 (bearer tokens)" --> A
  A --- DB
  A --- R
  J --- DB
  A -. adapters .-> P["Razorpay<br/>payments"]
  A -. adapters .-> S["MSG91 SMS, Amazon SES email"]
  A -. adapters .-> F["S3 storage, ClamAV scanning"]
  A -. adapters .-> V["Daily video"]
```

Design decisions worth knowing (details in [`docs/SYSTEM_DESIGN.md`](docs/SYSTEM_DESIGN.md)):

- **Modular monolith.** One deployable API, split into feature modules (`auth`, `appointments`, `payments`, `reviews`, ...). A module may use another module's *service* but never its repository or HTTP layer; a dependency-rule configuration (`apps/api/.dependency-cruiser.cjs`) states the rules.
- **The database is the last line of defence.** Double booking is prevented by a PostgreSQL exclusion constraint, not only by application checks. Twenty simultaneous bookers for one slot yield exactly one booking; this is a test.
- **One writer for appointment state.** Every status change goes through a single state machine with compare-and-set updates, so two racing actors cannot both win.
- **Transactional outbox.** Side effects (payment follow-ups, notifications) are written in the same transaction as the change that caused them and delivered at least once by idempotent consumers.
- **Provider adapters.** Payments, SMS, email, storage, malware scanning and video each sit behind an interface with a mock for development and tests. Mocks are **refused at start-up in production**.
- **Money is integer paise.** Never floating point, anywhere.
- **Same-origin web.** The browser talks only to the Next.js origin, which proxies `/api/v1`, so authentication cookies are first-party and HTTP-only and no token is ever readable by JavaScript.

## Tech stack

| Layer | Technology |
|---|---|
| Web | Next.js 16 (App Router), React 19, Tailwind CSS 4, TanStack Query, React Hook Form, Zod |
| API | Node.js, Express 4, TypeScript, Prisma 6, Zod (validation and OpenAPI generation), Pino |
| Data | PostgreSQL 16 (PostGIS optional: radius search falls back to a Haversine query), Redis (production: shared rate limits; optional job queue via BullMQ) |
| Auth | One-time codes by SMS or email, email and password (Argon2id), TOTP two-step verification with recovery codes (required for admin and clinic roles), rotating refresh tokens |
| Mobile | Flutter (patients) |
| Integrations | Razorpay, MSG91, Amazon SES, Amazon S3 with KMS, ClamAV, Daily, Sentry |
| Testing | Vitest, Testing Library, Playwright, axe-core, Flutter test |
| Tooling | pnpm workspaces, GitHub Actions, Docker |

## Repository layout

```
apps/
  api/        REST API (Express + Prisma). src/modules/<feature>, src/adapters, src/platform
    prisma/   schema.prisma and every migration (hand-written SQL for constraints Prisma cannot express)
    test/     integration tests against a real, embedded PostgreSQL
  web/        Next.js web application. app/ (routes), components/, lib/, messages/ (en, hi)
    tests/    unit and component tests, and Playwright end-to-end tests
  mobile/     Flutter patient app
docs/         PRD, system design, schema, API, security, QA plan, deployment, launch readiness
infra/        Dockerfiles and the local docker-compose stack
render.yaml   Render Blueprint for a one-click public demo
(apps/api/vercel.json and apps/api/api/ are the Vercel serverless entry for the live demo)
site/         The static project site published to GitHub Pages
```

## Getting started

### Prerequisites
- **Node.js 20 or newer** and **pnpm** (the version is pinned in `package.json`; `corepack enable` installs it)
- A PostgreSQL database. Either **Docker**, or nothing at all: the repository can start an embedded PostgreSQL for you (no PostGIS; radius search uses the fallback)
- Flutter 3.16 or newer only if you want to run the mobile app

### Run it locally

```bash
git clone https://github.com/Officialshivam136/Doctorconnect.git
cd Doctorconnect
pnpm install

cp .env.example .env
# Fill the three required secrets, each with:  openssl rand -base64 48
#   JWT_ACCESS_SECRET, OTP_HMAC_SECRET, MFA_ENC_KEY
# Optional: set SEED_ADMIN_PASSWORD to create a demo admin account.

# 1. A database, either with Docker (PostGIS + Redis) ...
docker compose -f infra/docker-compose.yml up -d
# ... or without Docker, an embedded PostgreSQL on port 54330
#     (then set DATABASE_URL=postgresql://dc:dc@localhost:54330/doctorconnect):
pnpm --filter @doctorconnect/api dev:db

# 2. Create the tables and sample data (all fictional)
pnpm --filter @doctorconnect/api db:migrate
pnpm --filter @doctorconnect/api db:seed

# 3. Start the API and the web app (two terminals)
pnpm --filter @doctorconnect/api dev      # http://localhost:4000
pnpm --filter @doctorconnect/web dev      # http://localhost:3000
```

Open <http://localhost:3000>.

### Signing in during development
- **Patients** sign in with a mobile number. In development no SMS is sent: the one-time code is written to the **API console** as `devOnlyCode` (email codes appear as `devOnlyText`). Codes last five minutes and allow five wrong tries; the sign-in screens have a *Send a new code* button.
- **Doctors, clinics and admins** register or sign in with email and password on the "Doctor, clinic or admin" tab. Admin and clinic accounts must set up two-step verification on first sign-in.
- The seeded demo doctors (`aarav.demo@`, `meera.demo@`, `kabir.demo@doctorconnect.test`) use the password you set in `SEED_ADMIN_PASSWORD`. They are not shown to patients until you set `SEED_DEMO_BOOKABLE=true` before seeding (or approve them from the admin account).

> Console senders and mock providers exist only for development. The API **refuses to start in production** with any of them enabled.

### The mobile app

```bash
cd apps/mobile
flutter pub get
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000/api/v1   # Android emulator
```

See [`apps/mobile/README.md`](apps/mobile/README.md). The mobile app has passed its analyzer, unit, widget and API contract tests but **has not yet been run on a physical phone**.

## Deploy a public demo

Live demos run at **<https://doctorconnect-demo.onrender.com>** (Render: web app, API and PostgreSQL) and **<https://doctorconnect-demo.vercel.app>** (Vercel with a Prisma Postgres database); see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#public-demo-on-vercel-live). The repository also contains a one-click Render Blueprint for deploying your own copy:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Officialshivam136/Doctorconnect)

The [`render.yaml`](render.yaml) Blueprint creates everything a demo needs and wires it together: **a PostgreSQL database, the API and the web app**. Click the button, sign in to Render, and press *Apply*. The first start applies all database migrations and fills the database with fictional sample data.

A demo runs with `DEMO_MODE=true`, which means:

- **Sample data only**: seven fictional doctors with schedules and ratings, a clinic, a patient with past and upcoming visits, an issued visit summary, a support request and a doctor waiting for verification.
- **Five shared sample accounts** (patient, doctor, clinic administrator, support agent, platform admin) with **one-click sign-in** on the sign-in page. Their details are public by design; two-step verification is skipped for them, and they cannot be suspended or have two-step verification changed.
- **Nothing real happens**: payments are simulated, no SMS or email is sent, uploads and video are mocks. A banner says so on every page.
- **The API refuses `DEMO_MODE` in production**, so it can never be switched on by accident for real patients.

Render's free plan sleeps services after 15 idle minutes (about a minute to wake), and deletes the free database after 30 days (a new one starts again from the sample data). Do not put real information in a demo. For real patients, follow [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): real providers, Redis, and an India region.

## Configuration

All configuration is by environment variable, validated at start-up (a missing or weak secret stops the server with a clear message). [`.env.example`](.env.example) documents every variable. The ones you will touch first:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `MFA_ENC_KEY` | Required secrets (32+ characters each) |
| `DATA_ENC_KEY` | Optional key that encrypts sensitive text at rest (visit reasons, visit summaries, support messages). Falls back to `MFA_ENC_KEY`. **Losing it makes that data unreadable.** |
| `REDIS_URL` | Required in production, for rate limits shared across instances |
| `SMS_PROVIDER`, `EMAIL_PROVIDER` | `console` (development) or `msg91` / `ses` |
| `PAYMENT_PROVIDER` | `mock` (development) or `razorpay` |
| `STORAGE_PROVIDER`, `SCANNER_PROVIDER` | `mock` or `s3` / `clamav` |
| `DEMO_MODE` | `true` creates sample data and shared sample accounts for a public demo. Refused in production |
| `ONLINE_CONSULTS_ENABLED`, `VIDEO_PROVIDER` | Video visits stay off until a real two-device test call has been made |
| `LATE_CANCEL_REFUND_PERCENT`, `NO_SHOW_REFUND_PERCENT`, `PLATFORM_COMMISSION_BPS` | Business rules. Defaults are placeholders awaiting a business decision |

## Testing and quality gates

```bash
pnpm --filter @doctorconnect/api typecheck
pnpm --filter @doctorconnect/api test         # real PostgreSQL (embedded, or set TEST_DATABASE_URL)
pnpm --filter @doctorconnect/web lint         # type check
pnpm --filter @doctorconnect/web test         # unit and component tests
pnpm --filter @doctorconnect/web test:e2e     # builds the app, then drives a real browser against the real API
```

Last full run, recorded in [`docs/QA_TEST_PLAN.md`](docs/QA_TEST_PLAN.md):

| Suite | Result |
|---|---|
| API integration tests (real PostgreSQL) | 685 passed, 1 skipped (a PostGIS comparison that needs PostGIS and runs in CI) |
| Web unit and component tests | 76 passed |
| Browser end-to-end tests (Chrome), including WCAG 2.1 A/AA accessibility scans | 23 passed |
| Mobile (analyzer, unit and widget, contract tests against the real API) | clean; 104 unit and widget, 20 contract |

What the tests deliberately pin down: no double booking under concurrency, refunds that can never be paid twice, "stranger gets 404" authorization on every resource, notifications that never contain a visit reason, and the safety rules around suspending accounts.

> **Honest note on CI.** The workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) has never run on GitHub before this repository was published. Everything in it passes on the developer machine, except that the architecture check (`deps:check`, dependency-cruiser) cannot run under the TypeScript 7 this repository uses, and the browser and mobile jobs have not yet been proven on GitHub's Linux runners. **The first runs may therefore show failures.** They are known gaps, listed in [`docs/LAUNCH_READINESS.md`](docs/LAUNCH_READINESS.md), not hidden ones.

## API

The API is versioned under `/api/v1` and responds with a consistent envelope (`{ data, meta }` or `{ error: { code, message } }`). The OpenAPI 3.1 document is generated from the same Zod schemas the server validates with, and **a test fails if a route and the document disagree**:

```
GET http://localhost:4000/api/v1/openapi.json
```

Human-readable reference: [`docs/API_SPECIFICATION.md`](docs/API_SPECIFICATION.md). Highlights: idempotency keys on booking and rescheduling, `404` (not `403`) for resources that belong to someone else, and rate limits on the public and sign-in routes.

## Security and privacy

Health data is sensitive, so the defaults are conservative. The full model is in [`docs/SECURITY.md`](docs/SECURITY.md). In short:

- **Least privilege.** Deny-by-default role permissions. Receptionists and support agents can never reach medical content.
- **Encryption at rest** (AES-256-GCM, per-value IV) for visit reasons, visit summaries and support messages. Private doctor notes are never returned to patients.
- **No health information in notifications.** SMS and email say *when* and *with whom*, never *why*. This is tested.
- **Strong authentication.** Argon2id passwords, account lockout, rotating refresh tokens with reuse detection, TOTP two-step verification mandatory for privileged roles, CSRF protection for cookie sessions.
- **Uploads are untrusted.** Real file-type checks, size limits, malware scanning, private storage, short-lived signed links.
- **Auditability.** Sensitive actions (verification decisions, refunds, suspensions, viewing an account or a support request) are written to an audit log.
- **Content-Security-Policy** and standard security headers on every page.

A security review was carried out before the public demo went up; its findings (one high-severity account-takeover flaw, among others, all fixed) and its limits are in [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md), and the checks that proved them now run on every build. To report a vulnerability, see [`SECURITY.md`](SECURITY.md).

## Documentation

| Document | What it covers |
|---|---|
| [`docs/PRD.md`](docs/PRD.md) | Product requirements and scope |
| [`docs/SYSTEM_DESIGN.md`](docs/SYSTEM_DESIGN.md) | Architecture and module rules |
| [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md) | Data model and constraints |
| [`docs/API_SPECIFICATION.md`](docs/API_SPECIFICATION.md) | Endpoints, errors, contracts |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model and controls |
| [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) | The pre-deployment security review: what was tested, what was found and fixed, what is accepted, what is not covered |
| [`docs/RENDER_SETUP.md`](docs/RENDER_SETUP.md) | Step-by-step guide to putting the demo on Render |
| [`docs/QA_TEST_PLAN.md`](docs/QA_TEST_PLAN.md) | What is tested, how, and the latest results |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Production runbook (not yet executed) |
| [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md) | Phase-by-phase build log and decisions |
| [`docs/LAUNCH_READINESS.md`](docs/LAUNCH_READINESS.md) | What must happen before real patients use it |

## Project status and limitations

Built in ten phases: foundations and auth, provider onboarding and verification, search and discovery, the appointment engine, payments and notifications, the web dashboards, the mobile app, video visits, QA and launch review, and (most recently) reviews, the notification centre, support and account administration, and visit summaries.

**Before a public launch, at minimum:**

1. **Run each external integration once in its sandbox**: Razorpay, MSG91, S3 with ClamAV, Daily, SES. They are tested only against fakes.
2. **Run the mobile app on real devices** and the Docker images and CI jobs that have never run.
3. **Legal and compliance review**: privacy policy and terms, India's DPDP Act obligations, and telemedicine rules. In particular, **visit summaries are not legal e-prescriptions** (no doctor signature, no enforced registration number).
4. **Product decisions still open**: no-show restrictions, handling of bookings with a later-suspended provider, and the refund and commission defaults.
5. **Native-speaker review of the Hindi text.** Doctor, clinic, admin and support screens, and notification wording, are English only for now.
6. A key-management and rotation plan for `DATA_ENC_KEY`.

The complete, prioritized list is in [`docs/LAUNCH_READINESS.md`](docs/LAUNCH_READINESS.md).

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). The short version: keep the module boundaries, add a test with every behaviour change, never put real personal data in fixtures, and run the type check and tests before opening a pull request.

## License

No open-source license has been added yet. Until one is chosen, all rights are reserved by the author. If you would like to use this code, please open an issue.

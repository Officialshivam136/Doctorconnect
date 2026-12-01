# DoctorConnect

Doctor discovery and appointment booking for Noida, India. See `docs/` (PRD, system design, schema, API, security, QA plan, implementation plan + current status).

## Quick start (Windows/macOS/Linux)
```bash
pnpm install
cp .env.example .env            # then fill the three secrets (openssl rand -base64 48)

# Database: either Docker (PostGIS) ...
docker compose -f infra/docker-compose.yml up -d
# ... or, without Docker, an embedded Postgres (no PostGIS):
pnpm --filter @doctorconnect/api dev:db     # DATABASE_URL=postgresql://dc:dc@localhost:54330/doctorconnect

pnpm --filter @doctorconnect/api db:migrate
pnpm --filter @doctorconnect/api db:seed    # fictional data only
pnpm --filter @doctorconnect/api dev        # API  :4000
pnpm --filter @doctorconnect/web dev        # Web  :3000 (proxies /api/v1 to the API)
```
In development the OTP is written to the API log (`devOnlyCode`); console senders are refused in production.

## Tests
```bash
pnpm --filter @doctorconnect/api test       # runs against a real embedded PostgreSQL (or TEST_DATABASE_URL)
```

## Quality gates
```bash
pnpm --filter @doctorconnect/api typecheck
pnpm --filter @doctorconnect/api deps:check   # architecture rules: no cycles, module isolation
pnpm --filter @doctorconnect/api test
```
API reference: `GET /api/v1/openapi.json` (a test keeps it in sync with the routes).

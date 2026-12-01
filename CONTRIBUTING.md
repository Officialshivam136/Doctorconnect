# Contributing

Thank you for helping. This project handles health-related data and money, so a few rules matter more than usual.

## Set up

Follow [Getting started](README.md#getting-started) in the README. You need Node.js 20 or newer and pnpm; a database is provided by Docker or by the embedded PostgreSQL (`pnpm --filter @doctorconnect/api dev:db`).

## Before opening a pull request

Run everything that applies to your change and say in the pull request what you ran:

```bash
pnpm --filter @doctorconnect/api typecheck
pnpm --filter @doctorconnect/api test
pnpm --filter @doctorconnect/web lint
pnpm --filter @doctorconnect/web test
pnpm --filter @doctorconnect/web test:e2e     # when you change a screen or a user journey
```

## Rules

1. **Respect the module boundaries.** A module may call another module's *service*. It must not import another module's repository, controller or routes (see `apps/api/.dependency-cruiser.cjs`). Adapters for outside services must not import modules.
2. **Every behaviour change comes with a test.** For access rules, test the failure too: another person's id must return 404, a role without the permission must return 403.
3. **Never put real personal data in code, fixtures, screenshots or logs.** Use obviously fictional names and addresses. Notifications must never contain a visit reason, diagnosis or medicine.
4. **Money is integer paise.** No floating point.
5. **Database changes are migrations.** Add a new folder under `apps/api/prisma/migrations`; never edit one that has been applied. Constraints Prisma cannot express go in the SQL by hand. If you generate a migration with `prisma migrate diff`, check it does not drop the hand-written search indexes.
6. **Document new endpoints.** Add them to `apps/api/src/openapi/spec.ts`; a test fails if a route and the document disagree.
7. **Strings.** Patient-facing text goes in `apps/web/messages/en.ts` *and* `hi.ts` (the compiler enforces both). Do not machine-translate payment, refund or consent wording without review.
8. **Accessibility.** The browser tests run automated WCAG 2.1 A and AA checks; keep them passing and keep controls keyboard-operable.

## Commit messages

Say what changed and why, in the imperative ("Fix the dead end after the code attempts run out"). Reference the document or decision when one exists.

## Reporting security problems

Not in a public issue. See [`SECURITY.md`](SECURITY.md).

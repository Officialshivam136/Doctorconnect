#!/bin/sh
# Start command for hosts without a "pre-deploy" step (Render's free plan): apply any new database migrations, then start the API.
# Migrations are safe to repeat. If one fails the script stops and the deploy fails loudly, instead of serving traffic on a stale schema.
set -e
pnpm exec prisma migrate deploy
exec node dist/server.js

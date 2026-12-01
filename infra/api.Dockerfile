# syntax=docker/dockerfile:1
# Build context is the repository root:  docker build -f infra/api.Dockerfile .
FROM node:24-slim AS base
RUN npm install -g pnpm@12.21.0 \
 && apt-get update && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /repo

FROM base AS build
# Every workspace manifest must be present for --frozen-lockfile to resolve the lockfile.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @doctorconnect/api...
COPY apps/api apps/api
RUN pnpm --filter @doctorconnect/api db:generate && pnpm --filter @doctorconnect/api build

FROM base AS run
ENV NODE_ENV=production
COPY --from=build /repo /repo
USER node
WORKDIR /repo/apps/api
EXPOSE 4000
# Migrations are applied by the deploy pipeline (`pnpm db:migrate`), not at container start.
CMD ["node", "dist/server.js"]

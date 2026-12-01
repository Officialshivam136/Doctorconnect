# syntax=docker/dockerfile:1
# Build context is the repository root:  docker build -f infra/web.Dockerfile --build-arg API_ORIGIN=http://api:4000 .
# UNTESTED: written from the build steps that work locally; Docker was not available when this was authored.
FROM node:24-slim AS base
RUN npm install -g pnpm@12.21.0
WORKDIR /repo

FROM base AS build
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @doctorconnect/web...
COPY apps/web apps/web
# next.config.ts bakes the API proxy target into the build, so it must be known here.
ARG API_ORIGIN=http://localhost:4000
ENV API_ORIGIN=$API_ORIGIN NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @doctorconnect/web build

FROM base AS run
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build /repo /repo
USER node
WORKDIR /repo/apps/web
EXPOSE 3000
# CSP_CONNECT_EXTRA (space separated https origins, e.g. the document bucket) is read when the server starts.
CMD ["pnpm", "exec", "next", "start", "-p", "3000"]

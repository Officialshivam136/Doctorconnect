import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import * as Sentry from "@sentry/node";
import { Redis } from "ioredis";
import { RedisStore } from "rate-limit-redis";
import { createApp } from "./app.js";
import { buildAdapters } from "./adapters/factory.js";
import { loadConfig } from "./platform/config.js";
import { createLogger } from "./platform/logger.js";
import { checkDatabase } from "./platform/db-check.js";
import { ensureDemoData } from "./demo/seed-demo.js";
import { BullScheduler, IntervalScheduler, type Job, type JobScheduler } from "./platform/jobs.js";

const cfg = loadConfig();
const logger = createLogger(cfg.LOG_LEVEL);
const prisma = new PrismaClient();

// Error monitoring. No request bodies, cookies or headers are ever sent: they can carry tokens and health data.
if (cfg.SENTRY_DSN) {
  Sentry.init({
    dsn: cfg.SENTRY_DSN,
    environment: cfg.NODE_ENV,
    // Collect nothing request-related: bodies, cookies, headers and query strings can carry tokens and health data.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.headers;
        delete event.request.query_string;
      }
      return event;
    },
  });
}
const onError = cfg.SENTRY_DSN
  ? (err: unknown, ctx: { requestId: string }) => Sentry.withScope((scope) => { scope.setTag("requestId", ctx.requestId); Sentry.captureException(err); })
  : undefined;

// Shared rate limits across instances when Redis is configured (required in production by loadConfig).
const redis = cfg.REDIS_URL ? new Redis(cfg.REDIS_URL, { maxRetriesPerRequest: 2 }) : undefined;
const rateLimitStore = redis
  ? (prefix: string) => new RedisStore({ prefix: `rl:${prefix}`, sendCommand: (...args: string[]) => redis.call(args[0]!, ...args.slice(1)) as Promise<any> })
  : undefined;

const app = createApp({ prisma, cfg, logger, ...buildAdapters(cfg, logger), rateLimitStore, onError });

// Refuse to serve traffic against a database that lacks the booking safety constraints, the right encoding/locale
// or required extensions: a missing constraint would silently re-enable double booking.
const dbCheck = await checkDatabase(prisma, { production: cfg.NODE_ENV === "production" });
for (const w of dbCheck.warnings) logger.warn(w);
if (dbCheck.problems.length) {
  for (const p of dbCheck.problems) logger.fatal(p);
  await prisma.$disconnect();
  process.exit(1);
}

// A public demo gets its sample world on first start (once; never in production, which loadConfig refuses).
if (cfg.DEMO_MODE) {
  logger.warn("DEMO_MODE is on: sample data and shared sample accounts. Do not put real information in this deployment.");
  await ensureDemoData(prisma, cfg, logger);
}

// Background work: outbox relay, hold expiry, refunds, payment reconciliation, reminders, notification delivery.
// Every job is claim-safe, so running them on several instances is correct; bullmq (Redis) makes each fire once per interval.
const jobs = app.locals.jobs as Job[];
const scheduler: JobScheduler | undefined =
  cfg.JOBS_DRIVER === "off" ? undefined
  : cfg.JOBS_DRIVER === "bullmq" ? new BullScheduler(new Redis(cfg.REDIS_URL!, { maxRetriesPerRequest: null }) as never, logger, onError && ((err) => onError(err, { requestId: "job" })))
  : new IntervalScheduler(logger, onError && ((err) => onError(err, { requestId: "job" })));
await scheduler?.start(jobs);
if (!scheduler) logger.warn("JOBS_DRIVER=off: refunds, notifications and hold expiry are NOT running in this process");

const server = app.listen(cfg.PORT, () => logger.info(`API listening on :${cfg.PORT}`));
const shutdown = () => server.close(async () => {
  await scheduler?.stop(); await prisma.$disconnect(); redis?.disconnect(); await Sentry.close(2000); process.exit(0); });
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

import type { IncomingMessage, ServerResponse } from "node:http";
import { PrismaClient } from "@prisma/client";
import { waitUntil } from "@vercel/functions";
import { createApp } from "./app.js";
import { buildAdapters } from "./adapters/factory.js";
import { ensureDemoData } from "./demo/seed-demo.js";
import { loadConfig } from "./platform/config.js";
import { createLogger } from "./platform/logger.js";
import { RequestDrivenJobs, type Job } from "./platform/jobs.js";

/**
 * Serverless entry (Vercel). The same application as server.ts, with two differences that follow from the host:
 *  - there is no long-running process, so background jobs are started by incoming requests (RequestDrivenJobs), and a write
 *    request schedules one more tick a few seconds later so what it queued (a notification, say) is processed promptly;
 *  - the database is prepared once per cold start (a demo's sample data is created if the database is empty).
 */
const cfg = loadConfig();
const logger = createLogger(cfg.LOG_LEVEL);
const prisma = new PrismaClient();
const app = createApp({ prisma, cfg, logger, ...buildAdapters(cfg, logger) });
const jobs = new RequestDrivenJobs(app.locals.jobs as Job[], logger);

let ready: Promise<void> | undefined;
const boot = async () => {
  if (cfg.DEMO_MODE) {
    try { await ensureDemoData(prisma, cfg, logger); }
    catch (err) { logger.warn({ err }, "demo data was not created (another instance may have just done it)"); }
  }
};
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  await (ready ??= boot());
  waitUntil(jobs.tick());
  if (WRITES.has(req.method ?? "")) res.on("finish", () => waitUntil(new Promise<void>((r) => setTimeout(r, 4_000)).then(() => jobs.tick())));
  return app(req as never, res as never);
}

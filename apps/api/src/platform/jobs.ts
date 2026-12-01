import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { Logger } from "./logger.js";

/**
 * A recurring background job. EVERY job in this application is safe to run concurrently from several processes
 * (rows are claimed with SKIP LOCKED or compare-and-set) and safe to repeat, so a scheduler only needs to make sure
 * each one runs regularly, not exactly once.
 */
export type Job = { name: string; everyMs: number; run: () => Promise<unknown> };
export type JobErrorHook = (err: unknown, ctx: { job: string }) => void;

export interface JobScheduler {
  start(jobs: Job[]): Promise<void>;
  stop(): Promise<void>;
}

/** In-process timers. Never overlaps a job with itself; one failing job never stops the others. */
export class IntervalScheduler implements JobScheduler {
  private timers: NodeJS.Timeout[] = [];
  private running = new Set<Promise<void>>();
  private stopped = false;
  constructor(private logger: Logger, private onError?: JobErrorHook) {}

  async start(jobs: Job[]) {
    this.stopped = false;
    for (const job of jobs) {
      let busy = false;
      const tick = () => {
        if (busy || this.stopped) return;
        busy = true;
        const p = this.runOne(job).finally(() => { busy = false; this.running.delete(p); });
        this.running.add(p);
      };
      const t = setInterval(tick, job.everyMs);
      t.unref();
      this.timers.push(t);
    }
  }

  /** Runs one job now, logging (never throwing) its failure. Exposed so tests and operators can trigger a job. */
  async runOne(job: Job): Promise<void> {
    try {
      const r = await job.run();
      if (typeof r === "number" && r > 0) this.logger.info({ job: job.name, count: r }, "job processed items");
    } catch (err) {
      this.logger.error({ job: job.name, err }, "background job failed");
      this.onError?.(err, { job: job.name });
    }
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await Promise.allSettled([...this.running]);
  }
}

/**
 * BullMQ scheduler: Redis holds the schedule, so a job fires once per interval across the whole fleet instead of once
 * per instance, with retries and an inspectable history. Type-checked but NEVER RUN against a real Redis in this
 * project's test environment (none available): treat as unverified until exercised in staging.
 */
export class BullScheduler implements JobScheduler {
  private queue?: Queue;
  private worker?: Worker;
  constructor(private connection: ConnectionOptions, private logger: Logger, private onError?: JobErrorHook, private queueName = "doctorconnect-jobs") {}

  async start(jobs: Job[]) {
    const byName = new Map(jobs.map((j) => [j.name, j]));
    this.queue = new Queue(this.queueName, { connection: this.connection, prefix: "dc" });
    for (const j of jobs) {
      await this.queue.upsertJobScheduler(j.name, { every: j.everyMs }, { name: j.name, opts: { removeOnComplete: 50, removeOnFail: 200, attempts: 1 } });
    }
    this.worker = new Worker(this.queueName, async (bull) => {
      const job = byName.get(bull.name);
      if (!job) return;
      await job.run();
    }, { connection: this.connection, prefix: "dc", concurrency: 4 });
    this.worker.on("failed", (bull, err) => {
      this.logger.error({ job: bull?.name, err }, "background job failed");
      this.onError?.(err, { job: bull?.name ?? "unknown" });
    });
  }

  async stop() {
    await this.worker?.close();
    await this.queue?.close();
  }
}

/**
 * For hosts where nothing runs between requests (serverless): due jobs are started alongside incoming requests instead of
 * on timers. Safe for the same reason the timers are: every job is claim-safe, so any number of instances can tick at once.
 * Each job runs at most once per `minGapMs` per instance, and a tick never overlaps the previous one.
 */
export class RequestDrivenJobs {
  private lastStart = new Map<string, number>();
  private inFlight: Promise<void> | null = null;
  constructor(private jobs: Job[], private logger: Logger, private minGapMs = 5_000, private clock: () => number = Date.now) {}

  /** Starts whichever jobs are due and returns a promise the platform can keep alive. Never throws. */
  tick(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    const now = this.clock();
    const due = this.jobs.filter((j) => now - (this.lastStart.get(j.name) ?? -Infinity) >= Math.max(j.everyMs, this.minGapMs));
    if (due.length === 0) return Promise.resolve();
    for (const j of due) this.lastStart.set(j.name, now);
    this.inFlight = Promise.all(due.map(async (j) => {
      try { await j.run(); } catch (err) { this.logger.error({ job: j.name, err }, "background job failed"); }
    })).then(() => { this.inFlight = null; });
    return this.inFlight;
  }
}

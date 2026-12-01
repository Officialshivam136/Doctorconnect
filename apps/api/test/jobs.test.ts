import { afterAll, describe, expect, it, vi } from "vitest";
import { createLogger } from "../src/platform/logger.js";
import { IntervalScheduler, type Job } from "../src/platform/jobs.js";
import { backoffMs, safeError } from "../src/modules/outbox/outbox.service.js";
import { makeHarness } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("IntervalScheduler", () => {
  it("runs jobs repeatedly, never overlapping a job with itself", async () => {
    let active = 0, max = 0, runs = 0;
    const slow: Job = { name: "slow", everyMs: 5, run: async () => { active++; max = Math.max(max, active); runs++; await sleep(40); active--; } };
    const s = new IntervalScheduler(createLogger("silent"));
    await s.start([slow]);
    await sleep(200);
    await s.stop();
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(max).toBe(1);
  });

  it("one failing job is reported and does not stop the others", async () => {
    const errors: string[] = [];
    let good = 0;
    const s = new IntervalScheduler(createLogger("silent"), (_e, ctx) => errors.push(ctx.job));
    await s.start([
      { name: "bad", everyMs: 5, run: async () => { throw new Error("boom"); } },
      { name: "good", everyMs: 5, run: async () => { good++; } },
    ]);
    await sleep(120);
    await s.stop();
    expect(errors).toContain("bad");
    expect(good).toBeGreaterThanOrEqual(3);
  });

  it("stop() waits for a running job and stops scheduling new ones", async () => {
    let finished = false, runs = 0;
    const s = new IntervalScheduler(createLogger("silent"));
    await s.start([{ name: "j", everyMs: 5, run: async () => { runs++; await sleep(60); finished = true; } }]);
    await sleep(20);
    await s.stop();
    expect(finished).toBe(true);
    const after = runs;
    await sleep(60);
    expect(runs).toBe(after);
  });

  it("the application's job list covers every background duty, with sane intervals", () => {
    const jobs = (h.app.locals.jobs as Job[]).map((j) => j.name).sort();
    expect(jobs).toEqual([
      "appointments.expire-holds", "appointments.expire-proposals", "notifications.deliver", "notifications.reminders", "outbox.relay",
      "payments.process-refunds", "payments.reconcile", "payments.sync-refunds",
    ]);
    for (const j of h.app.locals.jobs as Job[]) { expect(j.everyMs).toBeGreaterThanOrEqual(1000); expect(j.everyMs).toBeLessThanOrEqual(10 * 60_000); }
  });
});

describe("outbox retry", () => {
  it("backs off exponentially, capped at 15 minutes", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([5000, 10000, 20000, 40000]);
    expect(backoffMs(30)).toBe(15 * 60_000);
  });

  it("scrubs emails and phone numbers from stored errors", () => {
    const e = safeError(new Error("send to a.b+c@example.test and +91 98765 43210 failed"));
    expect(e).not.toMatch(/example\.test|98765/);
    expect(e.length).toBeLessThanOrEqual(300);
  });

  it("a failing consumer is retried only once its backoff has elapsed, then published; success clears the error", async () => {
    const outbox = h.app.locals.outbox as import("../src/modules/outbox/outbox.service.js").OutboxService;
    const ev = await outbox.add(h.prisma, "test.retry", `agg-${Date.now()}`, { x: 1 });
    await runRetryScenario(outbox, ev.id, new Date(Date.now() + 5_000), async () => { throw new Error("temporary outage"); });
  });

  async function runRetryScenario(outbox: import("../src/modules/outbox/outbox.service.js").OutboxService, id: string, t0: Date, fail: () => Promise<void>) {
    let r = await outbox.relayOnce(fail, 5000, t0);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    let row = await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "PENDING", attempts: 1, lastError: "temporary outage" });
    expect(row.nextAttemptAt.getTime()).toBe(t0.getTime() + 5000);

    const called = vi.fn(async () => {});
    await outbox.relayOnce(called, 5000, new Date(t0.getTime() + 1000)); // not due yet
    expect(called).not.toHaveBeenCalledWith(expect.objectContaining({ id }));

    await outbox.relayOnce(called, 5000, new Date(t0.getTime() + 6000)); // due
    row = await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "PUBLISHED", lastError: null });
  }

  it("parks an event that keeps failing instead of retrying forever", async () => {
    const outbox = h.app.locals.outbox as import("../src/modules/outbox/outbox.service.js").OutboxService;
    const ev = await outbox.add(h.prisma, "test.poison", `agg-${Date.now()}`, {});
    let now = new Date(Date.now() + 5_000); // margin: the database stamps the event with its own clock
    for (let i = 0; i < 10; i++) {
      await outbox.relayOnce(async (m) => { if (m.id === ev.id) throw new Error("always fails"); }, 5000, now);
      now = new Date(now.getTime() + 16 * 60_000);
    }
    const row = await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 10 });
    const again = vi.fn(async () => {});
    await outbox.relayOnce(again, 5000, new Date(now.getTime() + 3_600_000));
    expect(again).not.toHaveBeenCalledWith(expect.objectContaining({ id: ev.id }));
  });
});

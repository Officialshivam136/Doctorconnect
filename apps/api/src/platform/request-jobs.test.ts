import { describe, expect, it } from "vitest";
import { RequestDrivenJobs, type Job } from "./jobs.js";
import { createLogger } from "./logger.js";

const logger = createLogger("silent");
const make = (jobs: Job[], now: { t: number }, gap = 5_000) => new RequestDrivenJobs(jobs, logger, gap, () => now.t);

describe("request-driven jobs (serverless hosting)", () => {
  it("runs a job when it is due, and not again before its interval has passed", async () => {
    const now = { t: 1_000_000 };
    let runs = 0;
    const j = make([{ name: "fast", everyMs: 3_000, run: async () => { runs++; } }], now);
    await j.tick();
    expect(runs).toBe(1);
    now.t += 4_000; // inside the 5 second floor, even though the job says 3 seconds
    await j.tick();
    expect(runs).toBe(1);
    now.t += 1_500;
    await j.tick();
    expect(runs).toBe(2);
  });

  it("honours each job's own, longer interval", async () => {
    const now = { t: 0 };
    const ran: string[] = [];
    const j = make([
      { name: "often", everyMs: 5_000, run: async () => { ran.push("often"); } },
      { name: "rarely", everyMs: 60_000, run: async () => { ran.push("rarely"); } },
    ], now);
    await j.tick(); now.t += 10_000;
    await j.tick(); now.t += 10_000;
    await j.tick();
    expect(ran.filter((x) => x === "often")).toHaveLength(3);
    expect(ran.filter((x) => x === "rarely")).toHaveLength(1);
  });

  it("never overlaps a tick with the previous one, and concurrent callers share it", async () => {
    const now = { t: 0 };
    let active = 0, peak = 0, runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const j = make([{ name: "slow", everyMs: 1_000, run: async () => { runs++; active++; peak = Math.max(peak, active); await gate; active--; } }], now);
    const a = j.tick(), b = j.tick(), c = j.tick();
    now.t += 60_000; // even much later, a tick still in flight is not started a second time
    const d = j.tick();
    release();
    await Promise.all([a, b, c, d]);
    expect(runs).toBe(1);
    expect(peak).toBe(1);
  });

  it("a failing job never stops the others and never throws into the request", async () => {
    const now = { t: 0 };
    let good = 0;
    const j = make([
      { name: "broken", everyMs: 1_000, run: async () => { throw new Error("database is down"); } },
      { name: "fine", everyMs: 1_000, run: async () => { good++; } },
    ], now);
    await expect(j.tick()).resolves.toBeUndefined();
    expect(good).toBe(1);
    now.t += 6_000;
    await j.tick(); // the broken one is retried later, not given up on
    expect(good).toBe(2);
  });
});

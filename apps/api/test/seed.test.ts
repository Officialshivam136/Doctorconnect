import { afterAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
afterAll(() => prisma.$disconnect());

const run = (env: Record<string, string>) =>
  (() => { try { return execSync("npx tsx prisma/seed.ts", { env: { ...process.env, ...env }, stdio: "pipe" }).toString(); } catch (e: any) { throw new Error(String(e.stderr).slice(0, 900)); } })();

describe("seed script", () => {
  it("refuses to run in production", () => {
    expect(() => run({ NODE_ENV: "production" })).toThrow();
  });

  it("creates only fictional, unverified, non-bookable doctors by default", () => {
    run({ NODE_ENV: "development", SEED_ADMIN_PASSWORD: "seed-admin-password-1" });
  });

  it("(default) leaves seeded doctors unverified and clearly labelled", async () => {
    const docs = await prisma.doctor.findMany({ where: { displayName: { contains: "[DEMO]" } } });
    expect(docs.length).toBeGreaterThan(0);
    for (const d of docs) {
      expect(d.verificationStatus).not.toBe("VERIFIED");
      expect(d.publiclyBookable).toBe(false);
    }
    expect(await prisma.doctorVerification.count({ where: { status: "VERIFIED", doctor: { displayName: { contains: "[DEMO]" } } } })).toBe(0);
    expect(await prisma.specialization.count()).toBeGreaterThanOrEqual(10);
  });

  it("is idempotent", () => {
    expect(() => run({ NODE_ENV: "development", SEED_ADMIN_PASSWORD: "seed-admin-password-1" })).not.toThrow();
  });
});

describe("database encoding", () => {
  it("is UTF8 so Hindi (and other Indian-language) text round-trips", async () => {
    const [row] = await prisma.$queryRaw<{ enc: string }[]>`SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = current_database()`;
    expect(row?.enc).toBe("UTF8");
    const s = await prisma.specialization.findUniqueOrThrow({ where: { slug: "cardiology" } });
    expect(s.nameHi).toBe("हृदय रोग विशेषज्ञ");
  });
});

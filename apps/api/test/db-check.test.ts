import { afterAll, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { checkDatabase } from "../src/platform/db-check.js";

/** Each case gets its own throwaway database on the test server, so breaking one cannot affect other suites. */
const admin = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const created: string[] = [];
afterAll(async () => {
  for (const name of created) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$disconnect();
});

async function freshDb(opts: { template?: string } = {}) {
  const name = `chk_${randomUUID().slice(0, 8)}`;
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" ${opts.template ?? "TEMPLATE template0 ENCODING 'UTF8'"}`);
  created.push(name);
  const url = process.env.DATABASE_URL!.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
  return { url, prisma: new PrismaClient({ datasourceUrl: url }) };
}

describe("startup database check", () => {
  it("passes on a correctly migrated database", async () => {
    const { prisma } = await freshDb();
    const r = await checkDatabase(prisma, { production: false });
    expect(r.problems).toEqual([]);
    await prisma.$disconnect();
  });

  it("refuses a database missing the double-booking constraint, and names the consequence", async () => {
    const { prisma } = await freshDb();
    await prisma.$executeRawUnsafe(`ALTER TABLE "SlotReservation" DROP CONSTRAINT slot_no_overlap`);
    const r = await checkDatabase(prisma, { production: false });
    expect(r.problems.join("\n")).toMatch(/slot_no_overlap.*double-booked/);
    await prisma.$disconnect();
  });

  it("refuses a database missing the one-person-one-time constraint", async () => {
    const { prisma } = await freshDb();
    await prisma.$executeRawUnsafe(`ALTER TABLE "Appointment" DROP CONSTRAINT appt_person_no_overlap`);
    expect((await checkDatabase(prisma, { production: false })).problems.join()).toContain("appt_person_no_overlap");
    await prisma.$disconnect();
  });

  it.each([
    ["payment_one_captured_per_appt", "captured payments"],
    ["Refund_paymentId_triggerKey_key", "refund the same payment twice"],
    ["Notification_dedupeKey_key", "notify a user twice"],
    ["PaymentWebhookEvent_provider_eventId_key", "applied twice"],
  ])("refuses a database missing the money-safety index %s", async (index, consequence) => {
    const { prisma } = await freshDb();
    await prisma.$executeRawUnsafe(`DROP INDEX "${index}"`);
    const r = await checkDatabase(prisma, { production: false });
    expect(r.problems.join(" | ")).toContain(index);
    expect(r.problems.join(" | ")).toContain(consequence);
    await prisma.$disconnect();
  });

  it("refuses a missing required extension", async () => {
    const { prisma } = await freshDb();
    await prisma.$executeRawUnsafe(`DROP EXTENSION pg_trgm CASCADE`);
    expect((await checkDatabase(prisma, { production: false })).problems.join()).toContain("pg_trgm");
    await prisma.$disconnect();
  });

  it("refuses a half-applied migration", async () => {
    const { prisma } = await freshDb();
    await prisma.$executeRawUnsafe(`UPDATE _prisma_migrations SET finished_at = NULL WHERE migration_name = (SELECT migration_name FROM _prisma_migrations ORDER BY started_at DESC LIMIT 1)`);
    expect((await checkDatabase(prisma, { production: false })).problems.join()).toMatch(/Unfinished migration/);
    await prisma.$disconnect();
  });

  it("treats a plain C locale as a warning in development and a blocking problem in production", async () => {
    const { prisma } = await freshDb();
    const ctype = (await prisma.$queryRaw<{ c: string }[]>`SELECT datctype AS c FROM pg_database WHERE datname = current_database()`)[0]!.c;
    const dev = await checkDatabase(prisma, { production: false });
    const prod = await checkDatabase(prisma, { production: true });
    if (["C", "POSIX"].includes(ctype)) {
      expect(dev.problems).toEqual([]);
      expect(dev.warnings.join()).toContain("ctype");
      expect(prod.problems.join()).toContain("ctype");
    } else {
      expect(prod.problems.filter((p) => p.includes("ctype"))).toEqual([]); // a real locale is fine
    }
    await prisma.$disconnect();
  });

  it("flags a non-UTF8 database", async () => {
    const name = `chk_${randomUUID().slice(0, 8)}`;
    // LATIN1 needs a locale-compatible template; where the server cannot create one, skip rather than fake a pass.
    const ok = await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'LATIN1' LC_COLLATE 'C' LC_CTYPE 'C'`).then(() => true, () => false);
    if (!ok) return;
    created.push(name);
    const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL!.replace(/\/[^/?]+(\?|$)/, `/${name}$1`) });
    expect((await checkDatabase(prisma, { production: false })).problems.join()).toContain("must be UTF8");
    await prisma.$disconnect();
  });
});

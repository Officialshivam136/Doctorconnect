import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, seedUser } from "./helpers.js";

/**
 * Phase 1 verification of the booking engine's foundation: the database itself must refuse
 * overlapping active reservations for one doctor, no matter how many writers race.
 * (The full booking service and its HTTP concurrency tests arrive in Phase 4.)
 */
const h = makeHarness();
afterAll(() => h.close());

async function newDoctor() {
  const { user } = await seedUser(h.prisma, "DOCTOR");
  return h.prisma.doctor.create({ data: { userId: user.id, displayName: "Dr. Fictional Test" } });
}
const at = (minutes: number, base = Date.UTC(2030, 0, 1, 4, 0)) => new Date(base + minutes * 60_000);

describe("slot_no_overlap exclusion constraint", () => {
  it("lets exactly one of N concurrent identical reservations succeed", async () => {
    const d = await newDoctor();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(0), endsAt: at(15), status: "HELD" } }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await h.prisma.slotReservation.count({ where: { doctorId: d.id } })).toBe(1);
  });

  it("rejects partially overlapping ranges under concurrency (never two active rows overlap)", async () => {
    const d = await newDoctor();
    // Overlapping ranges: every pair shares time with its neighbour.
    const ranges = [[0, 30], [10, 40], [20, 50], [5, 25], [25, 35], [45, 60]] as const;
    await Promise.allSettled(
      ranges.map(([s, e]) => h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(s), endsAt: at(e), status: "CONFIRMED" } })),
    );
    const rows = await h.prisma.slotReservation.findMany({ where: { doctorId: d.id }, orderBy: { startsAt: "asc" } });
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.startsAt.getTime()).toBeGreaterThanOrEqual(rows[i - 1]!.endsAt.getTime());
  });

  it("treats adjacent slots as non-overlapping", async () => {
    const d = await newDoctor();
    await h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(0), endsAt: at(15) } });
    await expect(h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(15), endsAt: at(30) } })).resolves.toBeTruthy();
  });

  it("allows different doctors to hold the same time", async () => {
    const [a, b] = [await newDoctor(), await newDoctor()];
    await h.prisma.slotReservation.create({ data: { doctorId: a.id, startsAt: at(0), endsAt: at(15) } });
    await expect(h.prisma.slotReservation.create({ data: { doctorId: b.id, startsAt: at(0), endsAt: at(15) } })).resolves.toBeTruthy();
  });

  it("frees the slot once a reservation is released or expired", async () => {
    const d = await newDoctor();
    const first = await h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(0), endsAt: at(15) } });
    await expect(h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(0), endsAt: at(15) } })).rejects.toThrow();
    await h.prisma.slotReservation.update({ where: { id: first.id }, data: { status: "EXPIRED" } });
    await expect(h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(0), endsAt: at(15) } })).resolves.toBeTruthy();
  });

  it("rejects inverted time ranges", async () => {
    const d = await newDoctor();
    await expect(h.prisma.slotReservation.create({ data: { doctorId: d.id, startsAt: at(15), endsAt: at(0) } })).rejects.toThrow();
  });
});

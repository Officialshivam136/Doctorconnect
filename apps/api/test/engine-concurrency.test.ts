import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { act, assertInvariants, at, book, bookBody, insertAppt, makeDoctor, makePatient } from "./engine-fixtures.js";

/**
 * CRITICAL ACCEPTANCE: concurrent requests must never produce two overlapping active bookings for one doctor,
 * and the appointment/reservation state must stay consistent whatever the interleaving.
 * These tests drive the real HTTP API with simultaneous clients against a real PostgreSQL.
 */
const h = makeHarness();
afterAll(() => h.close());

const count = (rs: { status: number }[], status: number) => rs.filter((r) => r.status === status).length;
const live = (doctorId: string) => h.prisma.slotReservation.count({ where: { doctorId, status: { in: ["HELD", "CONFIRMED"] } } });

describe("the same slot", () => {
  it("20 patients race for one slot: exactly one wins, in every one of 5 rounds", async () => {
    const d = await makeDoctor(h);
    const patients = await Promise.all(Array.from({ length: 20 }, () => makePatient(h)));
    for (const [round, slot] of ["09:00", "09:15", "09:30", "09:45", "10:00"].entries()) {
      const rs = await Promise.all(patients.map((p) => book(h, p.bearer, bookBody(d, at(3, slot)))));
      expect(count(rs, 201), `round ${round}`).toBe(1);
      expect(count(rs, 409), `round ${round}`).toBe(19);
      for (const r of rs.filter((x) => x.status === 409)) expect(["SLOT_UNAVAILABLE", "ALREADY_BOOKED_AT_THAT_TIME"]).toContain(r.body.error.code);
      expect(await h.prisma.appointment.count({ where: { doctorId: d.doctor.id, startsAt: at(3, slot) } })).toBe(1);
      expect(await h.prisma.slotReservation.count({ where: { doctorId: d.doctor.id, startsAt: at(3, slot), status: { in: ["HELD", "CONFIRMED"] } } })).toBe(1);
    }
    expect(await live(d.doctor.id)).toBe(5);
    await assertInvariants(h, d.doctor.id);
  });

  it("different slots of one doctor do not block each other: 16 patients, 16 slots, 16 bookings", async () => {
    const d = await makeDoctor(h);
    const patients = await Promise.all(Array.from({ length: 16 }, () => makePatient(h)));
    const starts = Array.from({ length: 16 }, (_, i) => at(3, `${String(9 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`));
    const rs = await Promise.all(patients.map((p, i) => book(h, p.bearer, bookBody(d, starts[i]!))));
    expect(count(rs, 201)).toBe(16);
    expect(await live(d.doctor.id)).toBe(16);
    await assertInvariants(h, d.doctor.id);
  });

  it("a stale expired hold never blocks: 6 patients race for a slot whose old hold lapsed", async () => {
    const d = await makeDoctor(h);
    const old = await makePatient(h);
    await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: old.patient.id, startsAt: at(3, "09:00"), status: "PENDING_PAYMENT", holdExpiresAt: new Date(Date.now() - 60_000) });
    const patients = await Promise.all(Array.from({ length: 6 }, () => makePatient(h)));
    const rs = await Promise.all(patients.map((p) => book(h, p.bearer, bookBody(d, at(3, "09:00")))));
    expect(count(rs, 201)).toBe(1);
    expect(await h.prisma.appointment.count({ where: { patientId: old.patient.id, status: "EXPIRED" } })).toBe(1); // the lapsed hold was released by the winner's transaction
    expect(await live(d.doctor.id)).toBe(1);
    await assertInvariants(h, d.doctor.id);
  });
});

describe("the same patient", () => {
  it("10 simultaneous requests with one Idempotency-Key create exactly one appointment", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const key = randomUUID();
    const body = bookBody(d, at(3, "09:00"));
    const rs = await Promise.all(Array.from({ length: 10 }, () => book(h, p.bearer, body, key)));
    expect(count(rs, 201)).toBe(1);
    expect(count(rs, 200)).toBe(9);
    expect(new Set(rs.map((r) => r.body.data.id)).size).toBe(1);
    expect(await h.prisma.appointment.count({ where: { doctorId: d.doctor.id } })).toBe(1);
    expect(await h.prisma.outboxEvent.count({ where: { type: "appointment.created", aggregateId: rs[0]!.body.data.id } })).toBe(1);
  });

  it("5 simultaneous requests with different keys for one slot still create one appointment", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const rs = await Promise.all(Array.from({ length: 5 }, () => book(h, p.bearer, bookBody(d, at(3, "09:00")))));
    expect(count(rs, 201)).toBe(1);
    expect(count(rs, 409)).toBe(4);
    await assertInvariants(h, d.doctor.id);
  });

  it("the unpaid-hold cap holds under parallel requests: 6 parallel online bookings, 3 allowed", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const slots = ["14:00", "14:30", "15:00", "15:30"];
    const doctors = [d, await makeDoctor(h), await makeDoctor(h)]; // different doctors: different doctor locks, same patient lock
    const bodies = doctors.flatMap((doc) => slots.slice(0, 2).map((s) => bookBody(doc, at(3, s), { mode: "ONLINE", paymentMode: "ONLINE" })));
    // Same time on different doctors would trip the no-double-booking rule, so spread the times.
    bodies.forEach((b, i) => { b.startsAt = at(3, slots[i % 4]!); });
    const rs = await Promise.all(bodies.map((b) => book(h, p.bearer, b)));
    const ok = rs.filter((r) => r.status === 201).length;
    expect(ok).toBeLessThanOrEqual(3);
    expect(await h.prisma.appointment.count({ where: { patientId: p.patient.id, status: "PENDING_PAYMENT" } })).toBe(ok);
    expect(rs.filter((r) => r.status === 429).length + rs.filter((r) => r.status === 409).length + ok).toBe(6);
  });
});

describe("competing actions on one appointment", () => {
  it("approve and reject at once: exactly one decision is recorded", async () => {
    for (let round = 0; round < 4; round++) {
      const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
      const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
      const rs = await Promise.all([act(h, d.bearer, a, "approve"), act(h, d.bearer, a, "reject", { reason: "Not available then" })]);
      expect(count(rs, 200), `round ${round}`).toBe(1);
      const decisions = await h.prisma.outboxEvent.count({ where: { aggregateId: a, type: { in: ["appointment.confirmed", "appointment.rejected"] } } });
      expect(decisions).toBe(1);
      await assertInvariants(h, d.doctor.id);
    }
  });

  it("six simultaneous cancels (patient and doctor): one transition, one event, slot released once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const rs = await Promise.all([
      act(h, p.bearer, a, "cancel"), act(h, d.bearer, a, "cancel"), act(h, p.bearer, a, "cancel"),
      act(h, d.bearer, a, "cancel"), act(h, p.bearer, a, "cancel"), act(h, d.bearer, a, "cancel"),
    ]);
    expect(count(rs, 200)).toBeGreaterThanOrEqual(1);
    expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: a, type: "appointment.cancelled" } })).toBe(1);
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: a } })).status).toBe("CANCELLED");
    expect(await live(d.doctor.id)).toBe(0);
    await assertInvariants(h, d.doctor.id);
  });

  it("approve racing a patient cancel never leaves a confirmed slot behind a cancelled appointment", async () => {
    for (let round = 0; round < 4; round++) {
      const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
      const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
      const rs = await Promise.all([act(h, d.bearer, a, "approve"), act(h, p.bearer, a, "cancel")]);
      expect(rs.some((r) => r.status === 200)).toBe(true);
      const final = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a }, include: { reservation: true } });
      expect(["CONFIRMED", "CANCELLED"]).toContain(final.status);
      expect(final.reservation.status).toBe(final.status === "CANCELLED" ? "RELEASED" : "CONFIRMED");
      await assertInvariants(h, d.doctor.id);
    }
  });
});

describe("payment, expiry and reschedule races", () => {
  it("a late payment racing the expiry sweep always ends consistently (10 rounds)", async () => {
    for (let round = 0; round < 10; round++) {
      const d = await makeDoctor(h), p = await makePatient(h);
      const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(3, "09:00"), status: "PENDING_PAYMENT", holdExpiresAt: new Date(Date.now() - 1000) });
      const engine = h.app.locals.engine;
      const [pay, sweep] = await Promise.all([engine.confirmPayment(a.id), engine.expireDueHolds()]);
      void sweep;
      const final = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a.id }, include: { reservation: true } });
      expect(["CONFIRMED", "EXPIRED"], `round ${round}: ${JSON.stringify(pay)}`).toContain(final.status);
      // Slot is free in this test, so a verified payment must win, whichever order the two ran in.
      expect(final.status).toBe("CONFIRMED");
      expect(final.reservation.status).toBe("CONFIRMED");
      await assertInvariants(h, d.doctor.id);
    }
  });

  it("two appointments rescheduling into the same slot: one wins, the loser keeps its original time", async () => {
    for (let round = 0; round < 3; round++) {
      const d = await makeDoctor(h);
      const [p1, p2] = [await makePatient(h), await makePatient(h)];
      const a1 = (await book(h, p1.bearer, bookBody(d, at(5, "09:00")))).body.data.id;
      const a2 = (await book(h, p2.bearer, bookBody(d, at(5, "09:15")))).body.data.id;
      const target = at(5, "11:00");
      const rs = await Promise.all([act(h, p1.bearer, a1, "reschedule", { startsAt: target }, randomUUID()), act(h, p2.bearer, a2, "reschedule", { startsAt: target }, randomUUID())]);
      expect(count(rs, 200), `round ${round}`).toBe(1);
      const loser = rs[0]!.status === 200 ? a2 : a1;
      const original = loser === a1 ? at(5, "09:00") : at(5, "09:15");
      const l = await h.prisma.appointment.findUniqueOrThrow({ where: { id: loser }, include: { reservation: true } });
      expect(l.startsAt.getTime()).toBe(original.getTime());
      expect(l.status).toBe("CONFIRMED");
      expect(l.reservation.status).toBe("CONFIRMED");
      expect(await live(d.doctor.id)).toBe(2);
      await assertInvariants(h, d.doctor.id);
    }
  });

  it("three simultaneous expiry sweeps expire each hold once", async () => {
    const d = await makeDoctor(h);
    const ids: string[] = [];
    for (const [i, s] of ["09:00", "09:15", "09:30", "09:45"].entries()) {
      const p = await makePatient(h);
      ids.push((await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(3, s), status: i % 2 ? "PENDING_APPROVAL" : "PENDING_PAYMENT", holdExpiresAt: new Date(Date.now() - 5000) })).id);
    }
    const engine = h.app.locals.engine;
    const results = await Promise.all([engine.expireDueHolds(), engine.expireDueHolds(), engine.expireDueHolds()]);
    expect(results.reduce((a: number, b: number) => a + b, 0)).toBe(4);
    for (const id of ids) expect(await h.prisma.outboxEvent.count({ where: { aggregateId: id, type: "appointment.expired" } })).toBe(1);
    expect(await live(d.doctor.id)).toBe(0);
    await assertInvariants(h, d.doctor.id);
  });
});

describe("storm", () => {
  it("24 patients, 6 slots, then cancels and rebooks all at once: invariants hold throughout", async () => {
    const d = await makeDoctor(h);
    const patients = await Promise.all(Array.from({ length: 24 }, () => makePatient(h)));
    const slots = Array.from({ length: 6 }, (_, i) => at(4, `09:${String(i * 15).padStart(2, "0")}`));
    const wave1 = await Promise.all(patients.map((p, i) => book(h, p.bearer, bookBody(d, slots[i % 6]!))));
    expect(count(wave1, 201)).toBe(6);
    await assertInvariants(h, d.doctor.id);

    const winners = wave1.map((r, i) => ({ r, p: patients[i]! })).filter((x) => x.r.status === 201);
    const losers = wave1.map((r, i) => ({ r, p: patients[i]!, i })).filter((x) => x.r.status !== 201);
    const wave2 = await Promise.all([
      ...winners.map((w) => act(h, w.p.bearer, w.r.body.data.id, "cancel")),
      ...losers.map((l) => book(h, l.p.bearer, bookBody(d, slots[l.i % 6]!))),
    ]);
    expect(wave2.every((r) => [200, 201, 409].includes(r.status))).toBe(true);
    expect(await live(d.doctor.id)).toBeLessThanOrEqual(6);
    await assertInvariants(h, d.doctor.id);
  });
});

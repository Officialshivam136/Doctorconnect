import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { localParts } from "../src/platform/time.js";
import { act, assertInvariants, at, book, bookBody, insertAppt, makeDoctor, makePatient, makeStaff, makeVerifiedOrg, mint } from "./engine-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());

const inMin = (m: number) => new Date(Date.now() + m * 60_000);
const status = async (id: string) => (await h.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;
const events = async (id: string) => (await h.prisma.outboxEvent.findMany({ where: { aggregateId: id }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
const eventPayload = async (id: string, type: string) => (await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: id, type } })).payload as Record<string, unknown>;
const engine = () => h.app.locals.engine;

describe("approving booking requests", () => {
  it("the doctor approves: CONFIRMED, slot confirmed, hold cleared, patient is addressable in the event", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const r = await act(h, d.bearer, a, "approve");
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe("CONFIRMED");
    const row = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a }, include: { reservation: true } });
    expect(row.reservation).toMatchObject({ status: "CONFIRMED", holdExpiresAt: null });
    expect(await events(a)).toEqual(["appointment.created", "appointment.pending_approval", "appointment.confirmed"]);
    expect((await eventPayload(a, "appointment.confirmed")).patientUserId).toBe(p.user.id);
    await assertInvariants(h, d.doctor.id);
  });

  it("front-desk staff of the doctor's organization may approve; staff of another organization, other doctors and the patient may not", async () => {
    const { org, ownerBearer } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { bookingMode: "REQUEST", orgId: org.id }), p = await makePatient(h);
    const desk = await makeStaff(h, org.id, "RECEPTIONIST");
    const otherOrg = await makeVerifiedOrg(h);
    const otherDesk = await makeStaff(h, otherOrg.org.id, "RECEPTIONIST");
    const otherDoctor = await makeDoctor(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, otherDesk.bearer, a, "approve")).status).toBe(404);
    expect((await act(h, otherOrg.ownerBearer, a, "approve")).status).toBe(404);
    expect((await act(h, otherDoctor.bearer, a, "approve")).status).toBe(404);
    expect((await act(h, p.bearer, a, "approve")).status).toBe(403);
    expect(await status(a)).toBe("PENDING_APPROVAL");
    const ok = await act(h, desk.bearer, a, "approve");
    expect(ok.status).toBe(200);
    expect(ok.body.data.viewerRole).toBe("STAFF");
    void ownerBearer;
  });

  it("rejecting needs a reason, records it, frees the slot and marks the refund as owed", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h), p2 = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, d.bearer, a, "reject")).status).toBe(400);
    expect((await act(h, d.bearer, a, "reject", { reason: "no" })).status).toBe(400);
    const r = await act(h, d.bearer, a, "reject", { reason: "Away that morning" });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: "REJECTED", rejectedReason: "Away that morning" });
    expect((await eventPayload(a, "appointment.rejected")).refundEligible).toBe(true);
    expect((await book(h, p2.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201); // slot is free again
    await assertInvariants(h, d.doctor.id);
  });

  it("an approval after the window is an expiry, not an approval", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: a } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    const r = await act(h, d.bearer, a, "approve");
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("APPROVAL_WINDOW_EXPIRED");
    expect(await status(a)).toBe("EXPIRED");
    await assertInvariants(h, d.doctor.id);
  });

  it("cannot approve a request whose time has already passed", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(-30), status: "PENDING_APPROVAL", holdExpiresAt: inMin(600) });
    expect((await act(h, d.bearer, a.id, "approve")).body.error.code).toBe("TOO_LATE");
  });
});

describe("the visit", () => {
  it("check-in → start → complete, with the right people and the right moments", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id }), p = await makePatient(h);
    const desk = await makeStaff(h, org.id, "RECEPTIONIST");
    const early = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(300), status: "CONFIRMED" });
    expect((await act(h, desk.bearer, early.id, "check-in")).body.error.code).toBe("OUTSIDE_CHECKIN_WINDOW");

    const now = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: (await makePatient(h)).patient.id, startsAt: inMin(30), status: "CONFIRMED" });
    expect((await act(h, p.bearer, now.id, "check-in")).status).toBe(404); // not their appointment
    expect((await act(h, desk.bearer, now.id, "check-in")).body.data.status).toBe("CHECKED_IN");
    expect((await act(h, desk.bearer, now.id, "start")).status).toBe(403); // clinical step: doctor only
    expect((await act(h, d.bearer, now.id, "complete")).body.error.code).toBe("INVALID_TRANSITION"); // not started
    expect((await act(h, d.bearer, now.id, "start")).body.data.status).toBe("IN_PROGRESS");
    expect((await act(h, d.bearer, now.id, "complete")).body.data.status).toBe("COMPLETED");
    expect(await events(now.id)).toEqual(["appointment.checked_in", "appointment.in_progress", "appointment.completed"]);
    expect((await act(h, d.bearer, now.id, "cancel")).body.error.code).toBe("INVALID_TRANSITION"); // cannot undo a completed visit
  });

  it("check-in closes after the appointment", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const old = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(-180), status: "CONFIRMED" });
    expect((await act(h, d.bearer, old.id, "check-in")).body.error.code).toBe("OUTSIDE_CHECKIN_WINDOW");
  });

  it("no-show is only possible once the appointment has started, and not by the patient", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), p2 = await makePatient(h);
    const future = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(120), status: "CONFIRMED" });
    expect((await act(h, d.bearer, future.id, "no-show")).body.error.code).toBe("TOO_EARLY");
    const past = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p2.patient.id, startsAt: inMin(-20), status: "CONFIRMED" });
    expect((await act(h, p2.bearer, past.id, "no-show")).status).toBe(403);
    expect((await act(h, d.bearer, past.id, "no-show")).body.data.status).toBe("NO_SHOW");
  });

  it("illegal moves are refused whoever asks", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    for (const action of ["approve", "start", "complete"]) {
      const r = await act(h, d.bearer, a, action);
      expect(r.status, action).toBe(409);
      expect(r.body.error.code).toBe("INVALID_TRANSITION");
    }
    expect(await status(a)).toBe("CONFIRMED");
  });
});

describe("cancellation policy", () => {
  it("an early patient cancellation is free, frees the slot and is refund-eligible", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), p2 = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const r = await act(h, p.bearer, a, "cancel", { reason: "Plans changed" });
    expect(r.body.data).toMatchObject({ status: "CANCELLED", cancelledBy: "PATIENT", cancelledLate: false, cancelledReason: "Plans changed" });
    expect(await eventPayload(a, "appointment.cancelled")).toMatchObject({ cancelledBy: "PATIENT", cancelledLate: false, refundEligible: true });
    expect((await book(h, p2.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201);
  });

  it("a patient cancelling inside the free window is flagged late and not refund-eligible", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(60), status: "CONFIRMED", feePaise: 50000 });
    const r = await act(h, p.bearer, a.id, "cancel");
    expect(r.body.data).toMatchObject({ status: "CANCELLED", cancelledLate: true });
    expect(await eventPayload(a.id, "appointment.cancelled")).toMatchObject({ cancelledLate: true, refundEligible: false });
  });

  it("the doctor or staff cancelling is never late; an unpaid hold is never late", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id }), p = await makePatient(h), p2 = await makePatient(h), p3 = await makePatient(h);
    const desk = await makeStaff(h, org.id, "RECEPTIONIST");
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(45), status: "CONFIRMED" });
    expect((await act(h, d.bearer, a.id, "cancel", { reason: "Emergency" })).body.data).toMatchObject({ cancelledBy: "DOCTOR", cancelledLate: false });
    const b = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p2.patient.id, startsAt: inMin(100), status: "CONFIRMED" });
    expect((await act(h, desk.bearer, b.id, "cancel")).body.data).toMatchObject({ cancelledBy: "STAFF", cancelledLate: false });
    const c = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p3.patient.id, startsAt: inMin(150), status: "PENDING_PAYMENT" });
    expect((await act(h, p3.bearer, c.id, "cancel")).body.data.cancelledLate).toBe(false);
  });

  it("the free window is configurable", async () => {
    const strict = makeHarness({ CANCEL_FREE_HOURS: "48" });
    const d = await makeDoctor(strict), p = await makePatient(strict);
    const a = (await book(strict, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const sooner = makeHarness({ CANCEL_FREE_HOURS: "0" });
    expect((await act(sooner, p.bearer, a, "cancel")).body.data.cancelledLate).toBe(false); // 0h window: never late
    await sooner.close();
    const b = (await book(strict, p.bearer, bookBody(d, at(4, "09:00")))).body.data.id;
    const lateInStrict = await insertAppt(strict, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(24 * 60), status: "CONFIRMED" });
    expect((await act(strict, p.bearer, lateInStrict.id, "cancel")).body.data.cancelledLate).toBe(true); // 24h < 48h window
    void b;
    await strict.close();
  });

  it("cancelling twice is idempotent (one event); started, completed and foreign appointments are protected", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, other.bearer, a, "cancel")).status).toBe(404);
    expect((await act(h, p.bearer, a, "cancel")).status).toBe(200);
    expect((await act(h, p.bearer, a, "cancel")).status).toBe(200);
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: a, type: "appointment.cancelled" } })).toBe(1);

    const started = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: other.patient.id, startsAt: inMin(-10), status: "CONFIRMED" });
    expect((await act(h, other.bearer, started.id, "cancel")).body.error.code).toBe("TOO_LATE");
  });
});

describe("rescheduling", () => {
  it("moves the appointment atomically: same id and price, old slot freed, new slot confirmed", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), p2 = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data;
    const before = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a.id } });
    const r = await act(h, p.bearer, a.id, "reschedule", { startsAt: at(3, "11:00") }, randomUUID());
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ id: a.id, status: "CONFIRMED", feePaise: a.feePaise, rescheduleCount: 1 });
    expect(new Date(r.body.data.startsAt).getTime()).toBe(at(3, "11:00").getTime());
    const after = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a.id }, include: { reservation: true } });
    expect(after.reservationId).not.toBe(before.reservationId);
    expect(after.reservation.status).toBe("CONFIRMED");
    expect((await h.prisma.slotReservation.findUniqueOrThrow({ where: { id: before.reservationId } })).status).toBe("RELEASED");
    expect((await book(h, p2.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201); // old slot is bookable again
    expect(await eventPayload(a.id, "appointment.rescheduled")).toMatchObject({ by: "PATIENT" });
    await assertInvariants(h, d.doctor.id);
  });

  it("can move to the neighbouring slot (its own old slot never blocks it)", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "09:15") }, randomUUID())).status).toBe(200);
    await assertInvariants(h, d.doctor.id);
  });

  it("a replayed reschedule returns the original result and counts once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const key = randomUUID();
    const first = await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:00") }, key);
    const again = await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:00") }, key);
    expect(first.status).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: a } })).rescheduleCount).toBe(1);
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:15") }, key)).status).toBe(422); // same key, different request
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:15") })).status).toBe(400); // key required
  });

  it("a failed move leaves the original booking exactly as it was", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    await book(h, other.bearer, bookBody(d, at(3, "12:00")));
    const original = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a }, include: { reservation: true } });
    for (const [target, code] of [[at(3, "12:00"), "SLOT_UNAVAILABLE"], [at(3, "09:07"), "SLOT_NOT_OFFERED"], [at(3, "09:00"), "BAD_REQUEST"], [new Date(Date.now() - 3600_000), "SLOT_NOT_OFFERED"]] as const) {
      const r = await act(h, p.bearer, a, "reschedule", { startsAt: target }, randomUUID());
      expect([400, 409], code).toContain(r.status);
      expect(r.body.error.code).toBe(code === "BAD_REQUEST" ? "BAD_REQUEST" : code);
      const now = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a }, include: { reservation: true } });
      expect(now.startsAt.getTime()).toBe(original.startsAt.getTime());
      expect(now.reservationId).toBe(original.reservationId);
      expect(now.reservation.status).toBe("CONFIRMED");
      expect(now.rescheduleCount).toBe(0);
    }
    await assertInvariants(h, d.doctor.id);
  });

  it("patients are limited to a few reschedules; doctors are not", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "09:15") }, randomUUID())).status).toBe(200);
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "09:30") }, randomUUID())).status).toBe(200);
    const third = await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "09:45") }, randomUUID());
    expect(third.body.error.code).toBe("RESCHEDULE_LIMIT");
    const byDoctor = await act(h, d.bearer, a, "reschedule", { startsAt: at(3, "09:45") }, randomUUID());
    expect(byDoctor.status).toBe(200);
    expect(byDoctor.body.data.rescheduleCount).toBe(2); // the doctor's move is not charged to the patient
  });

  it("a patient cannot reschedule inside the free window, but the doctor can", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(60), status: "CONFIRMED" });
    expect((await act(h, p.bearer, a.id, "reschedule", { startsAt: at(3, "09:00") }, randomUUID())).body.error.code).toBe("TOO_LATE_TO_RESCHEDULE");
    expect((await act(h, d.bearer, a.id, "reschedule", { startsAt: at(3, "09:00") }, randomUUID())).status).toBe(200);
  });

  it("a patient moving a request-mode booking sends it back for approval; the doctor moving it does not", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    await act(h, d.bearer, a, "approve");
    const moved = await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:00") }, randomUUID());
    expect(moved.body.data.status).toBe("PENDING_APPROVAL");
    const res = (await h.prisma.appointment.findUniqueOrThrow({ where: { id: a }, include: { reservation: true } })).reservation;
    expect(res.status).toBe("HELD");
    expect(res.holdExpiresAt!.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    await act(h, d.bearer, a, "approve");
    expect((await act(h, d.bearer, a, "reschedule", { startsAt: at(3, "11:00") }, randomUUID())).body.data.status).toBe("CONFIRMED");
    await assertInvariants(h, d.doctor.id);
  });

  it("can move between a doctor's locations, and only to real slots there", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const second = await h.prisma.clinic.create({ data: { name: "Second Location", addressLine: "x", locality: "Sector 62", city: "Noida", state: "UP", pincode: "201309" } });
    await h.prisma.doctorClinic.create({ data: { doctorId: d.doctor.id, clinicId: second.id } });
    // The second location works 16:40-17:40 (1000-1060 minutes) on the day of the appointment.
    const weekday = localParts(at(3, "09:00"), "Asia/Kolkata").weekday;
    await h.prisma.availabilityRule.create({ data: { doctorId: d.doctor.id, clinicId: second.id, weekday, startMinute: 1000, endMinute: 1060, slotMinutes: 15, mode: "IN_PERSON" } });
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const r = await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "16:40"), clinicId: second.id }, randomUUID());
    expect(r.status).toBe(200);
    expect(r.body.data.clinic.id).toBe(second.id);
    expect((await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "09:30"), clinicId: second.id }, randomUUID())).body.error.code).toBe("SLOT_NOT_OFFERED"); // no window there at 09:30
  });

  it("only participants, and only unstarted bookings", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    expect((await act(h, other.bearer, a, "reschedule", { startsAt: at(3, "10:00") }, randomUUID())).status).toBe(404);
    const unpaid = (await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    expect((await act(h, p.bearer, unpaid, "reschedule", { startsAt: at(3, "14:30") }, randomUUID())).body.error.code).toBe("INVALID_TRANSITION");
  });
});

describe("holds expire", () => {
  it("the sweep expires lapsed payment holds and lapsed approval windows, and nothing else", async () => {
    const d = await makeDoctor(h);
    const mk = async (start: string, st: "PENDING_PAYMENT" | "PENDING_APPROVAL" | "CONFIRMED", hold: Date | null) => {
      const p = await makePatient(h);
      return insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(3, start), status: st, holdExpiresAt: hold });
    };
    const due1 = await mk("09:00", "PENDING_PAYMENT", inMin(-1)), due2 = await mk("09:15", "PENDING_APPROVAL", inMin(-1));
    const notDue = await mk("09:30", "PENDING_PAYMENT", inMin(10)), settled = await mk("09:45", "CONFIRMED", null);
    expect(await engine().expireDueHolds()).toBeGreaterThanOrEqual(2);
    expect(await status(due1.id)).toBe("EXPIRED");
    expect(await status(due2.id)).toBe("EXPIRED");
    expect(await status(notDue.id)).toBe("PENDING_PAYMENT");
    expect(await status(settled.id)).toBe("CONFIRMED");
    expect((await eventPayload(due1.id, "appointment.expired")).refundEligible).toBe(true);
    expect(await engine().expireDueHolds()).toBe(0); // idempotent
    const reopened = await book(h, (await makePatient(h)).bearer, bookBody(d, at(3, "09:00")));
    expect(reopened.status).toBe(201);
    await assertInvariants(h, d.doctor.id);
  });

  it("hold lengths come from configuration", async () => {
    const short = makeHarness({ HOLD_MINUTES: "3", APPROVAL_WINDOW_HOURS: "2" });
    const d = await makeDoctor(short), p = await makePatient(short);
    const r = await book(short, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }));
    const hold = new Date(r.body.data.holdExpiresAt).getTime() - Date.now();
    expect(hold).toBeGreaterThan(2 * 60_000);
    expect(hold).toBeLessThanOrEqual(3 * 60_000 + 2000);
    const req = await makeDoctor(short, { bookingMode: "REQUEST" });
    const q = await book(short, (await makePatient(short)).bearer, bookBody(req, at(3, "09:00")));
    expect(new Date(q.body.data.holdExpiresAt).getTime() - Date.now()).toBeLessThanOrEqual(2 * 3_600_000 + 2000);
    await short.close();
  });
});

describe("payment hand-off (server-side only)", () => {
  it("a verified payment confirms an instant booking, or sends a request-mode booking to the doctor; repeats are harmless", async () => {
    const inst = await makeDoctor(h), req = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h), p2 = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(inst, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    expect(await engine().confirmPayment(a)).toEqual({ outcome: "CONFIRMED" });
    expect(await engine().confirmPayment(a)).toEqual({ outcome: "ALREADY_APPLIED" });
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: a, type: "appointment.confirmed" } })).toBe(1);

    const b = (await book(h, p2.bearer, bookBody(req, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    expect(await engine().confirmPayment(b)).toEqual({ outcome: "PENDING_APPROVAL" });
    const row = await h.prisma.appointment.findUniqueOrThrow({ where: { id: b }, include: { reservation: true } });
    expect(row.reservation.holdExpiresAt!.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000); // payment hold replaced by the approval window
    await assertInvariants(h, inst.doctor.id);
    await assertInvariants(h, req.doctor.id);
  });

  it("a late payment revives the booking if, and only if, the slot is still free", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), rival = await makePatient(h);
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(3, "09:00"), status: "PENDING_PAYMENT", holdExpiresAt: inMin(-5) });
    await engine().expireDueHolds();
    expect(await status(a.id)).toBe("EXPIRED");
    expect(await engine().confirmPayment(a.id)).toEqual({ outcome: "REVIVED_CONFIRMED" });
    const row = await h.prisma.appointment.findUniqueOrThrow({ where: { id: a.id }, include: { reservation: true } });
    expect(row).toMatchObject({ status: "CONFIRMED" });
    expect(row.reservation.status).toBe("CONFIRMED");
    expect(row.reservationId).not.toBe(a.reservationId);
    expect((await book(h, rival.bearer, bookBody(d, at(3, "09:00")))).body.error.code).toBe("SLOT_UNAVAILABLE");
    await assertInvariants(h, d.doctor.id);
  });

  it("a late payment for a slot someone else has taken is reported as lost, so it can be refunded", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), rival = await makePatient(h);
    const a = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(3, "09:00"), status: "PENDING_PAYMENT", holdExpiresAt: inMin(-5) });
    expect((await book(h, rival.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201); // lazily releases the lapsed hold and takes the slot
    expect(await engine().confirmPayment(a.id)).toEqual({ outcome: "SLOT_LOST", refundRequired: true });
    expect(await status(a.id)).toBe("EXPIRED");
    await assertInvariants(h, d.doctor.id);
  });

  it("payments for cancelled or rejected bookings, or for doctors no longer bookable, must be refunded", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const cancelled = (await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    await act(h, p.bearer, cancelled, "cancel");
    expect(await engine().confirmPayment(cancelled)).toEqual({ outcome: "NOT_PAYABLE", refundRequired: true });

    const lapsed = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: at(4, "09:00"), status: "PENDING_PAYMENT", holdExpiresAt: inMin(-5) });
    await h.prisma.doctor.update({ where: { id: d.doctor.id }, data: { verificationStatus: "SUSPENDED", publiclyBookable: false } });
    expect(await engine().confirmPayment(lapsed.id)).toEqual({ outcome: "SLOT_LOST", refundRequired: true });
  });

  it("there is no HTTP route that can mark an appointment paid or change its status", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    for (const [m, path] of [["post", "pay"], ["post", "confirm-payment"], ["post", "payment"], ["post", "confirm"], ["patch", ""], ["put", ""]] as const) {
      const r = await h.api()[m](`/api/v1/appointments/${a}${path ? "/" + path : ""}`).set("Authorization", p.bearer).send({ status: "CONFIRMED", paid: true });
      expect([404], `${m} ${path}`).toContain(r.status);
    }
    expect(await status(a)).toBe("PENDING_PAYMENT");
  });
});

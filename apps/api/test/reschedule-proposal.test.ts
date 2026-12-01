import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { at, assertInvariants, book, bookBody, insertAppt, makeDoctor, makePatient, makeStaff, makeVerifiedOrg } from "./engine-fixtures.js";
import { assertMoney, paidAppointmentAt, runJob, settleAll } from "./payments-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());

const call = (bearer: string, id: string, path: string, body: object = {}) => h.api().post(`/api/v1/appointments/${id}/reschedule-proposal${path}`).set("Authorization", bearer).send(body);
const row = (id: string) => h.prisma.appointment.findUniqueOrThrow({ where: { id }, include: { reservation: true } });
const proposals = (id: string) => h.prisma.rescheduleProposal.findMany({ where: { appointmentId: id }, orderBy: { createdAt: "asc" } });

async function confirmed(over: { day?: number; time?: string } = {}) {
  const d = await makeDoctor(h);
  const p = await makePatient(h);
  const r = await book(h, p.bearer, bookBody(d, at(over.day ?? 3, over.time ?? "09:00")));
  expect(r.status).toBe(201);
  expect(r.body.data.status).toBe("CONFIRMED");
  return { d, p, id: r.body.data.id as string };
}

describe("a provider proposes a new time; the patient decides", () => {
  it("the patient's slot stays booked while the proposal is open, and both sides see it", async () => {
    const { d, p, id } = await confirmed();
    const r = await call(d.bearer, id, "", { startsAt: at(3, "10:00"), note: "Running late that morning" });
    expect(r.status).toBe(201);
    expect(r.body.data.proposal).toMatchObject({ note: "Running late that morning" });
    expect(new Date(r.body.data.proposal.startsAt).getTime()).toBe(at(3, "10:00").getTime());
    expect(r.body.data.actions).toMatchObject({ proposeReschedule: false, withdrawProposal: true, answerProposal: false });

    const a = await row(id);
    expect(a.status).toBe("CONFIRMED");
    expect(a.startsAt.getTime()).toBe(at(3, "09:00").getTime()); // unchanged until the patient answers
    expect(a.reservation.status).toBe("CONFIRMED");

    const seen = await h.api().get(`/api/v1/appointments/${id}`).set("Authorization", p.bearer);
    expect(seen.body.data.proposal.id).toBe(r.body.data.proposal.id);
    expect(seen.body.data.actions).toMatchObject({ answerProposal: true, proposeReschedule: false, withdrawProposal: false });
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: id, type: "appointment.reschedule_proposed" } })).toBe(1);
  });

  it("accepting moves the appointment, frees the old slot, keeps payment, and does not use up the patient's own reschedule allowance", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment } = await paidAppointmentAt(h, d, p, at(3, "09:00"));
    expect((await call(d.bearer, appt.id, "", { startsAt: at(3, "10:00") })).status).toBe(201);

    const r = await call(p.bearer, appt.id, "/accept");
    expect(r.status).toBe(200);
    expect(r.body.data.status).toBe("CONFIRMED");
    expect(new Date(r.body.data.startsAt).getTime()).toBe(at(3, "10:00").getTime());
    expect(r.body.data.proposal).toBeUndefined();
    expect(r.body.data.rescheduleCount).toBe(0);

    const a = await row(appt.id);
    expect(a.reservation.status).toBe("CONFIRMED");
    expect((await proposals(appt.id))[0]!.status).toBe("ACCEPTED");
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("CAPTURED");
    expect(await h.prisma.refund.count({ where: { paymentId: payment.id } })).toBe(0);
    // The old slot is open again for somebody else.
    const other = await makePatient(h);
    expect((await book(h, other.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201);
    await assertInvariants(h, d.doctor.id);
    // The provider (not the patient) is told it was accepted.
    const ev = await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: appt.id, type: "appointment.rescheduled" } });
    expect((ev.payload as { by: string }).by).toBe("PATIENT");
  });

  it("declining cancels the appointment and refunds the whole payment", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment } = await paidAppointmentAt(h, d, p, at(3, "09:00"));
    await call(d.bearer, appt.id, "", { startsAt: at(3, "10:00") });
    const r = await call(p.bearer, appt.id, "/decline");
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: "CANCELLED", cancelledBy: "PATIENT", cancelledLate: false });
    expect((await proposals(appt.id))[0]!.status).toBe("DECLINED");
    await settleAll(h);
    const refunds = await h.prisma.refund.findMany({ where: { paymentId: payment.id } });
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.amountPaise).toBe(payment.amountPaise); // in full
    await assertMoney(h, payment.id);
    expect((await row(appt.id)).reservation.status).toBe("RELEASED");
  });

  it("an offer nobody answers lapses: the original appointment stands, and a late answer is refused politely", async () => {
    const { d, p, id } = await confirmed();
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    await h.prisma.rescheduleProposal.updateMany({ where: { appointmentId: id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const late = await call(p.bearer, id, "/accept");
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("PROPOSAL_EXPIRED");
    const a = await row(id);
    expect(a.status).toBe("CONFIRMED");
    expect(a.startsAt.getTime()).toBe(at(3, "09:00").getTime());
    expect((await proposals(id))[0]!.status).toBe("EXPIRED");
    // and the doctor can propose again afterwards
    expect((await call(d.bearer, id, "", { startsAt: at(3, "10:15") })).status).toBe(201);
  });

  it("the background job lets old offers lapse without touching the appointment", async () => {
    const { d, id } = await confirmed();
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    await h.prisma.rescheduleProposal.updateMany({ where: { appointmentId: id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await runJob(h, "appointments.expire-proposals")).toBeGreaterThanOrEqual(1);
    expect((await proposals(id))[0]!.status).toBe("EXPIRED");
    expect((await row(id)).status).toBe("CONFIRMED");
  });

  it("if somebody else took the proposed time meanwhile, accepting fails politely and the patient can still decline", async () => {
    const { d, p, id } = await confirmed();
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    const other = await makePatient(h);
    expect((await book(h, other.bearer, bookBody(d, at(3, "10:00")))).status).toBe(201);
    const r = await call(p.bearer, id, "/accept");
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("SLOT_UNAVAILABLE");
    const a = await row(id);
    expect(a.status).toBe("CONFIRMED");
    expect(a.startsAt.getTime()).toBe(at(3, "09:00").getTime());
    expect((await proposals(id))[0]!.status).toBe("PENDING"); // the failed accept left everything as it was
    expect((await call(p.bearer, id, "/decline")).body.data.status).toBe("CANCELLED");
    await assertInvariants(h, d.doctor.id);
  });
});

describe("rules", () => {
  it("only one open proposal per appointment, even when five requests race", async () => {
    const { d, id } = await confirmed();
    const rs = await Promise.all(["10:00", "10:15", "10:30", "10:45", "11:00"].map((t) => call(d.bearer, id, "", { startsAt: at(3, t) })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 201)) expect(r.body.error.code).toBe("PROPOSAL_PENDING");
    expect((await proposals(id)).filter((x) => x.status === "PENDING")).toHaveLength(1);
  });

  it("the provider can take a proposal back; the patient can no longer answer it", async () => {
    const { d, p, id } = await confirmed();
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    expect((await call(d.bearer, id, "/withdraw")).body.data.proposal).toBeUndefined();
    expect((await call(p.bearer, id, "/accept")).body.error.code).toBe("NO_PROPOSAL");
    expect((await call(d.bearer, id, "/withdraw")).body.error.code).toBe("NO_PROPOSAL");
    expect((await row(id)).startsAt.getTime()).toBe(at(3, "09:00").getTime());
  });

  it("only the right people: the patient cannot propose, the doctor cannot answer for the patient, strangers see nothing", async () => {
    const { d, p, id } = await confirmed();
    expect((await call(p.bearer, id, "", { startsAt: at(3, "10:00") })).status).toBe(403);
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    expect((await call(d.bearer, id, "/accept")).status).toBe(403);
    expect((await call(d.bearer, id, "/decline")).status).toBe(403);
    expect((await call(p.bearer, id, "/withdraw")).status).toBe(403);
    const stranger = await makePatient(h);
    const otherDoc = await makeDoctor(h);
    for (const [who, path] of [[stranger, "/accept"], [stranger, ""], [otherDoc, ""], [otherDoc, "/withdraw"]] as const) {
      expect((await call(who.bearer, id, path, { startsAt: at(3, "10:30") })).status).toBe(404);
    }
    expect((await proposals(id)).filter((x) => x.status === "PENDING")).toHaveLength(1);
  });

  it("front-desk staff of the clinic can propose, the patient's reason stays private", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id });
    const staff = await makeStaff(h, org.id, "RECEPTIONIST");
    const p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: "private visit reason" }));
    const id = r.body.data.id as string;
    const prop = await call(staff.bearer, id, "", { startsAt: at(3, "10:00") });
    expect(prop.status).toBe(201);
    expect(prop.body.data.reason).toBeUndefined();
  });

  it("refuses times the doctor does not offer, the same time, too-close visits and appointments that are not confirmed", async () => {
    const { d, id } = await confirmed();
    expect((await call(d.bearer, id, "", { startsAt: at(3, "20:00") })).body.error.code).toBe("SLOT_NOT_OFFERED");
    expect((await call(d.bearer, id, "", { startsAt: at(3, "09:00") })).status).toBe(400);
    expect((await call(d.bearer, id, "", { startsAt: "not a date" })).status).toBe(400);
    expect((await proposals(id))).toHaveLength(0);

    const p2 = await makePatient(h);
    const soon = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p2.patient.id, startsAt: new Date(Date.now() + 30 * 60_000), status: "CONFIRMED" });
    expect((await call(d.bearer, soon.id, "", { startsAt: at(3, "10:00") })).body.error.code).toBe("TOO_LATE_TO_PROPOSE");
    const p3 = await makePatient(h);
    const pending = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p3.patient.id, startsAt: at(4, "09:00"), status: "PENDING_APPROVAL" });
    expect((await call(d.bearer, pending.id, "", { startsAt: at(4, "10:00") })).body.error.code).toBe("INVALID_TRANSITION");
  });

  it("a cancelled appointment's old offer cannot be accepted", async () => {
    const { d, p, id } = await confirmed();
    await call(d.bearer, id, "", { startsAt: at(3, "10:00") });
    await h.api().post(`/api/v1/appointments/${id}/cancel`).set("Authorization", p.bearer).send({});
    const r = await call(p.bearer, id, "/accept");
    expect([409]).toContain(r.status);
    expect((await row(id)).status).toBe("CANCELLED");
  });
});

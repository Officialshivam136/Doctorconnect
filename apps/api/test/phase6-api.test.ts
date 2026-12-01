import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { RazorpayGateway } from "../src/adapters/payments.js";
import { makeHarness } from "./helpers.js";
import { act, at, book, bookBody, insertAppt, makeDoctor, makePatient, mint } from "./engine-fixtures.js";
import { makeAdmin, onlineBooking, paidAppointmentAt, paidBooking, settleAll, startOrder, svc, verify } from "./payments-fixtures.js";

const h = makeHarness({ PLATFORM_COMMISSION_BPS: "1000" });
afterAll(() => h.close());
const dep = (bearer: string, method: "get" | "post" | "patch" | "delete", path = "", body?: object) => {
  const r = h.api()[method](`/api/v1/users/me/dependents${path}`).set("Authorization", bearer);
  return body ? r.send(body) : r;
};

describe("family members", () => {
  it("a patient can add, list, edit and remove family members", async () => {
    const p = await makePatient(h);
    const a = await dep(p.bearer, "post", "", { fullName: "Asha Verma", relationship: "PARENT", dob: "1958-04-02", gender: "FEMALE" });
    expect(a.status).toBe(201);
    expect(a.body.data).toMatchObject({ fullName: "Asha Verma", relationship: "PARENT", dob: "1958-04-02", gender: "FEMALE" });
    expect((await dep(p.bearer, "get")).body.data).toHaveLength(1);
    expect((await dep(p.bearer, "patch", `/${a.body.data.id}`, { fullName: "Asha D. Verma" })).body.data.fullName).toBe("Asha D. Verma");
    expect((await dep(p.bearer, "delete", `/${a.body.data.id}`)).status).toBe(200);
    expect((await dep(p.bearer, "get")).body.data).toHaveLength(0);
    expect(await h.prisma.auditLog.count({ where: { entityId: a.body.data.id, action: { startsWith: "dependent." } } })).toBe(3);
  });

  it("validates input: relationship, impossible or future birth dates, unknown fields", async () => {
    const p = await makePatient(h);
    for (const bad of [{ fullName: "A", relationship: "PARENT" }, { fullName: "Valid Name", relationship: "FRIEND" }, { fullName: "Valid Name", relationship: "CHILD", dob: "2999-01-01" }, { fullName: "Valid Name", relationship: "CHILD", dob: "2020-02-31" }, { fullName: "Valid Name", relationship: "CHILD", patientId: randomUUID() }]) {
      expect((await dep(p.bearer, "post", "", bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("one patient can never see, edit or remove another's family members (404, not 403)", async () => {
    const p = await makePatient(h), q = await makePatient(h);
    const mine = (await dep(p.bearer, "post", "", { fullName: "Private Person", relationship: "CHILD" })).body.data;
    expect(JSON.stringify((await dep(q.bearer, "get")).body)).not.toContain("Private Person");
    expect((await dep(q.bearer, "patch", `/${mine.id}`, { fullName: "Hijacked Name" })).status).toBe(404);
    expect((await dep(q.bearer, "delete", `/${mine.id}`)).status).toBe(404);
    expect((await dep(p.bearer, "get")).body.data[0].fullName).toBe("Private Person");
    expect((await dep(q.bearer, "patch", "/not-a-uuid", { fullName: "Valid Name" })).status).toBe(404);
  });

  it("only patients can manage them, and there is a cap of 10", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    expect((await dep(d.bearer, "get")).status).toBe(403);
    expect((await h.api().get("/api/v1/users/me/dependents")).status).toBe(401);
    for (let i = 0; i < 10; i++) expect((await dep(p.bearer, "post", "", { fullName: `Member ${i}`, relationship: "OTHER" })).status).toBe(201);
    const eleventh = await dep(p.bearer, "post", "", { fullName: "Member 11", relationship: "OTHER" });
    expect(eleventh.status).toBe(409);
    expect(eleventh.body.error.code).toBe("TOO_MANY_DEPENDENTS");
  });

  it("a family member with an upcoming appointment cannot be removed; booking for them works; others cannot be booked for", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), q = await makePatient(h);
    const kid = (await dep(p.bearer, "post", "", { fullName: "Little Verma", relationship: "CHILD" })).body.data;
    const b = await book(h, p.bearer, bookBody(d, at(3, "09:00"), { dependentId: kid.id }));
    expect(b.status).toBe(201);
    expect(b.body.data.bookedFor).toMatchObject({ name: "Little Verma", relationship: "CHILD" });
    expect((await book(h, p.bearer, bookBody(d, at(3, "09:30")))).body.data.bookedFor).toBeNull(); // for themselves
    const blocked = await dep(p.bearer, "delete", `/${kid.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe("HAS_UPCOMING_APPOINTMENTS");
    expect((await book(h, q.bearer, bookBody(d, at(3, "09:15"), { dependentId: kid.id }))).status).toBe(404); // not q's family
    await act(h, p.bearer, b.body.data.id, "cancel");
    expect((await dep(p.bearer, "delete", `/${kid.id}`)).status).toBe(200);
  });
});

describe("doctor earnings", () => {
  it("shows the ledger (gross, commission, net) with no patient details, to that doctor only", async () => {
    const d = await makeDoctor(h), other = await makeDoctor(h), p = await makePatient(h);
    const { appt } = await paidAppointmentAt(h, d, p, at(5, "09:00"), "CONFIRMED", 33333);
    await h.prisma.appointment.update({ where: { id: appt.id }, data: { status: "COMPLETED" } });
    await svc(h).handleEvent({ type: "appointment.completed", aggregateId: appt.id });
    const r = await h.api().get("/api/v1/payments/earnings").set("Authorization", d.bearer);
    expect(r.status).toBe(200);
    expect(r.body.data.totals).toEqual({ grossPaise: 33333, commissionPaise: 3333, netPaise: 30000, pendingNetPaise: 30000, settledNetPaise: 0 });
    expect(r.body.data.entries).toHaveLength(1);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(p.user.email!);
    expect(text).not.toContain(p.user.fullName);
    expect(text).not.toContain(p.patient.id);
    expect((await h.api().get("/api/v1/payments/earnings").set("Authorization", other.bearer)).body.data.totals.grossPaise).toBe(0);
    expect((await h.api().get("/api/v1/payments/earnings").set("Authorization", p.bearer)).status).toBe(403);
    expect((await h.api().get("/api/v1/payments/earnings")).status).toBe(401);
  });
});

describe("admin overview", () => {
  it("is admin-only, counts work waiting for a human, and exposes no personal data", async () => {
    const admin = await makeAdmin(h), p = await makePatient(h), d = await makeDoctor(h);
    for (const who of [p, d]) expect((await h.api().get("/api/v1/admin/overview").set("Authorization", who.bearer)).status).toBe(403);
    expect((await h.api().get("/api/v1/admin/overview")).status).toBe(401);

    const before = (await h.api().get("/api/v1/admin/overview").set("Authorization", admin.bearer)).body.data;
    expect(before.attention).toEqual(expect.objectContaining({ failedRefunds: expect.any(Number), failedOutboxEvents: expect.any(Number), capturedPaymentsNotApplied: expect.any(Number) }));

    const { payment: pay } = await paidAppointmentAt(h, d, p, at(6, "09:00"));
    await h.prisma.refund.create({ data: { paymentId: pay.id, amountPaise: 100, triggerKey: "OVERVIEW", status: "FAILED", lastError: "x" } });
    await h.prisma.payment.create({ data: { appointmentId: pay.appointmentId, provider: "MOCK", providerOrderId: `order_${randomUUID().slice(0, 8)}`, amountPaise: 1, status: "DUPLICATE" } });
    const doc = await makeDoctor(h, { status: "SUBMITTED" });
    await h.prisma.payment.update({ where: { id: pay.id }, data: { appliedAt: null, updatedAt: new Date(Date.now() - 10 * 60_000) } }).catch(() => undefined);
    const after = (await h.api().get("/api/v1/admin/overview").set("Authorization", admin.bearer)).body.data;
    expect(after.attention.failedRefunds).toBe(before.attention.failedRefunds + 1);
    expect(after.awaitingReview.doctors).toBe(before.awaitingReview.doctors + 1);
    expect(after.bookingsCreatedToday).toBeGreaterThanOrEqual(before.bookingsCreatedToday);
    expect(JSON.stringify(after)).not.toMatch(/@|fullName|email/);
    expect(doc.doctor.id).toBeTruthy();
  });
});

describe("development-only test payment", () => {
  it("plays the customer for the mock gateway, and the booking is still confirmed only by /payments/verify", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    expect(order.provider).toBe("MOCK");
    const sim = await h.api().post("/api/v1/payments/dev/simulate").set("Authorization", p.bearer).send({ orderId: order.orderId });
    expect(sim.status).toBe(200);
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("PENDING_PAYMENT"); // simulating alone confirms nothing
    const v = await verify(h, p, sim.body.data.orderId, sim.body.data.paymentId, sim.body.data.signature);
    expect(v.body.data.appointmentStatus).toBe("CONFIRMED");
  });

  it("cannot be used on someone else's order, and does not exist at all with a real gateway", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    expect((await h.api().post("/api/v1/payments/dev/simulate").set("Authorization", other.bearer).send({ orderId: order.orderId })).status).toBe(404);
    expect((await h.api().post("/api/v1/payments/dev/simulate").set("Authorization", d.bearer).send({ orderId: order.orderId })).status).toBe(403);

    const real = makeHarness({}, { gateway: new RazorpayGateway({ keyId: "rzp_test_x", keySecret: "key-secret", webhookSecret: "hook-secret" }) as never });
    try {
      const rp = await makePatient(real);
      const r = await real.api().post("/api/v1/payments/dev/simulate").set("Authorization", rp.bearer).send({ orderId: "order_anything" });
      expect(r.status).toBe(404); // the route is not mounted
      expect(JSON.stringify(r.body)).not.toMatch(/simulate|mock/i);
    } finally { await real.close(); }
  });
});

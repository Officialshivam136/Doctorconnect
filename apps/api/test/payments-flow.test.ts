import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { act, at, assertInvariants, book, bookBody, makeDoctor, makePatient, mint } from "./engine-fixtures.js";
import { assertMoney, makeAdmin, onlineBooking, paidAtGateway, paidBooking, postWebhook, runJob, settleAll, startOrder, svc, verify, webhookBody } from "./payments-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());

const apptRow = (id: string) => h.prisma.appointment.findUniqueOrThrow({ where: { id } });
const events = async (aggregateId: string) => (await h.prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);

describe("starting a payment", () => {
  it("creates an order priced by the server, and returns the same order on repeat", async () => {
    const d = await makeDoctor(h, { fee: 90000 }), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    expect(appt.status).toBe("PENDING_PAYMENT");
    const a = await startOrder(h, p, appt.id);
    expect(a.status).toBe(201);
    expect(a.body.data).toMatchObject({ amountPaise: 90000, currency: "INR", keyId: "mock_key_id" });
    expect(JSON.stringify(a.body)).not.toMatch(/secret/i);
    const b = await startOrder(h, p, appt.id);
    expect(b.body.data.orderId).toBe(a.body.data.orderId);
    expect(h.gateway.calls.createOrder).toBeGreaterThanOrEqual(1);
    expect(await h.prisma.payment.count({ where: { appointmentId: appt.id } })).toBe(1);
    expect((await h.prisma.payment.findFirstOrThrow({ where: { appointmentId: appt.id } })).status).toBe("CREATED");
  });

  it("a client cannot choose the amount", async () => {
    const d = await makeDoctor(h, { fee: 60000 }), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const r = await h.api().post("/api/v1/payments/orders").set("Authorization", p.bearer).send({ appointmentId: appt.id, amountPaise: 1 });
    expect(r.status).toBe(400); // strict body: unknown fields are refused
    expect((await startOrder(h, p, appt.id)).body.data.amountPaise).toBe(60000);
  });

  it("concurrent requests still produce exactly one order", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const rs = await Promise.all(Array.from({ length: 8 }, () => startOrder(h, p, appt.id)));
    expect(new Set(rs.map((r) => r.body.data.orderId)).size).toBe(1);
    expect(await h.prisma.payment.count({ where: { appointmentId: appt.id } })).toBe(1);
  });

  it("is refused for someone else's booking (404), for pay-at-clinic, for settled and for lapsed bookings", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    expect((await startOrder(h, other, appt.id)).status).toBe(404);
    expect((await startOrder(h, p, randomUUID())).status).toBe(404);

    const clinicBooking = await book(h, p.bearer, bookBody(d, at(3, "10:00")));
    expect((await startOrder(h, p, clinicBooking.body.data.id)).body.error.code).toBe("PAYMENT_NOT_REQUIRED");

    const paid = await paidBooking(h, d, p, 3, "11:00");
    expect((await startOrder(h, p, paid.appt.id)).body.error.code).toBe("NOT_PAYABLE");

    const lapsing = await onlineBooking(h, d, p, 3, "12:00");
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: lapsing.id } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    expect((await startOrder(h, p, lapsing.id)).body.error.code).toBe("HOLD_EXPIRED");
  });

  it("a doctor cannot pay (permission) and a gateway outage leaves the hold intact with a clear 503", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const asDoctor = await h.api().post("/api/v1/payments/orders").set("Authorization", d.bearer).send({ appointmentId: appt.id });
    expect(asDoctor.status).toBe(403);
    h.gateway.failNext.push({ op: "createOrder", kind: "outage" });
    const r = await startOrder(h, p, appt.id);
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe("PAYMENT_GATEWAY_UNAVAILABLE");
    expect(JSON.stringify(r.body)).not.toMatch(/unreachable|ECONN/i);
    expect(await h.prisma.payment.count({ where: { appointmentId: appt.id } })).toBe(0);
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    expect((await startOrder(h, p, appt.id)).status).toBe(201); // and it recovers
  });
});

describe("the checkout callback never lets a client mark a booking paid", () => {
  it("a good signature plus a captured payment confirms the booking, once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    const r = await verify(h, p, order.orderId, gp.id);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ result: "APPLIED", appointmentStatus: "CONFIRMED" });
    expect(r.body.data.payments[0]).toMatchObject({ status: "CAPTURED", amountPaise: 50000, refundedPaise: 0 });
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect((await h.prisma.slotReservation.findFirstOrThrow({ where: { appointment: { id: appt.id } } })).status).toBe("CONFIRMED");

    const again = await verify(h, p, order.orderId, gp.id);
    expect(again.status).toBe(200);
    expect(await events(order.paymentId)).toEqual(["payment.captured"]);
    expect((await events(appt.id)).filter((t) => t === "appointment.confirmed")).toHaveLength(1);
    await assertMoney(h, order.paymentId);
    await assertInvariants(h, d.doctor.id);
  });

  it("a forged signature is rejected and nothing changes", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    const r = await verify(h, p, order.orderId, gp.id, "a".repeat(64));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("INVALID_SIGNATURE");
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId } })).status).toBe("CREATED");
    expect(await h.prisma.auditLog.count({ where: { action: "payment.signature_invalid", entityId: order.paymentId } })).toBe(1);
  });

  it("even a valid signature does not confirm a payment the gateway has not captured", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    const gp = h.gateway.pay(order.orderId, { status: "created" });
    const r = await verify(h, p, order.orderId, gp.id);
    expect(r.body.data.result).toBe("PENDING");
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
  });

  it("a payment for the wrong amount is refused, and the booking is not confirmed", async () => {
    const d = await makeDoctor(h, { fee: 80000 }), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    const gp = h.gateway.pay(order.orderId, { amountPaise: 100 });
    const r = await verify(h, p, order.orderId, gp.id);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("PAYMENT_MISMATCH");
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    expect(await h.prisma.auditLog.count({ where: { action: "payment.mismatch", entityId: order.paymentId } })).toBe(1);
  });

  it("a payment made against a different order cannot be attached to this one", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await paidAtGateway(h, d, p, 3, "09:00");
    const b = await onlineBooking(h, d, p, 3, "10:00");
    const orderB = (await startOrder(h, p, b.id)).body.data;
    const r = await verify(h, p, orderB.orderId, a.gp.id); // a real, captured payment, but for order A
    expect(r.status).toBe(422);
    expect((await apptRow(b.id)).status).toBe("PENDING_PAYMENT");
  });

  it("cannot verify someone else's order", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const { order, gp } = await paidAtGateway(h, d, p);
    expect((await verify(h, other, order.orderId, gp.id)).status).toBe(404);
  });

  it("an authorized-only payment is captured by the server, then confirmed", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    h.gateway.manualCapture = true;
    try {
      const { appt, order, gp } = await paidAtGateway(h, d, p);
      expect(gp.status).toBe("authorized");
      const before = h.gateway.calls.capture;
      expect((await verify(h, p, order.orderId, gp.id)).body.data.appointmentStatus).toBe("CONFIRMED");
      expect(h.gateway.calls.capture).toBe(before + 1);
      expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    } finally { h.gateway.manualCapture = false; }
  });

  it("a request-mode doctor still has to approve a paid booking", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const { appt } = await paidBooking(h, d, p);
    const a = await apptRow(appt.id);
    expect(a.status).toBe("PENDING_APPROVAL");
    const approved = await act(h, d.bearer, appt.id, "approve");
    expect(approved.body.data.status).toBe("CONFIRMED");
  });

  it("a failed payment attempt keeps the order usable; a later success confirms the booking", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    const bad = h.gateway.pay(order.orderId, { status: "failed" });
    expect((await verify(h, p, order.orderId, bad.id)).body.data.result).toBe("FAILED");
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId } })).status).toBe("FAILED");
    expect((await startOrder(h, p, appt.id)).body.data.orderId).toBe(order.orderId); // same order, try again
    const good = h.gateway.pay(order.orderId);
    expect((await verify(h, p, order.orderId, good.id)).body.data.appointmentStatus).toBe("CONFIRMED");
    await assertMoney(h, order.paymentId);
  });

  it("only the owning patient can read payment state", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const { appt } = await paidBooking(h, d, p);
    expect((await h.api().get(`/api/v1/payments/appointments/${appt.id}`).set("Authorization", p.bearer)).body.data.payments).toHaveLength(1);
    expect((await h.api().get(`/api/v1/payments/appointments/${appt.id}`).set("Authorization", other.bearer)).status).toBe(404);
    expect((await h.api().get(`/api/v1/payments/appointments/${appt.id}`).set("Authorization", d.bearer)).status).toBe(403);
    expect((await h.api().get("/api/v1/payments/appointments/not-a-uuid").set("Authorization", p.bearer)).status).toBe(404);
  });
});

describe("webhooks", () => {
  it("rejects missing, wrong and body-altered signatures without touching anything", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, gp } = await paidAtGateway(h, d, p);
    const body = webhookBody("payment.captured", gp);
    expect((await postWebhook(h, body, { signature: null })).status).toBe(400);
    expect((await postWebhook(h, body, { signature: "0".repeat(64) })).status).toBe(400);
    expect((await postWebhook(h, body, { signature: h.gateway.signWebhook(body + " ") })).status).toBe(400);
    expect((await postWebhook(h, body, { signature: h.gateway.checkoutSignature(gp.orderId, gp.id) })).status).toBe(400); // checkout secret is not the webhook secret
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    expect(await h.prisma.paymentWebhookEvent.count({ where: { payload: { path: ["payment", "id"], equals: gp.id } } })).toBe(0);
  });

  it("needs an event id, and survives non-JSON and empty bodies", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { gp } = await paidAtGateway(h, d, p);
    const body = webhookBody("payment.captured", gp);
    expect((await postWebhook(h, body, { eventId: null })).status).toBe(400);
    expect((await postWebhook(h, "not json")).status).toBe(400);
    expect((await postWebhook(h, "")).status).toBe(400);
    expect((await postWebhook(h, "{}")).status).toBe(400);
  });

  it("a signed payment.captured confirms the booking; a redelivery of the same event does nothing more", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    const body = webhookBody("payment.captured", gp);
    const eventId = `evt_${randomUUID()}`;
    const r1 = await postWebhook(h, body, { eventId });
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ received: true, duplicate: false });
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    const fetchedBefore = h.gateway.calls.fetchPayment;
    const r2 = await postWebhook(h, body, { eventId });
    expect(r2.body).toEqual({ received: true, duplicate: true });
    expect(h.gateway.calls.fetchPayment).toBe(fetchedBefore); // not even re-read
    expect(await events(order.paymentId)).toEqual(["payment.captured"]);
    expect((await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "MOCK", eventId } } })).processedAt).not.toBeNull();
  });

  it("the same payment delivered under different event ids (captured and order.paid) is applied once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    await postWebhook(h, webhookBody("payment.captured", gp));
    await postWebhook(h, webhookBody("order.paid", gp));
    await postWebhook(h, webhookBody("payment.authorized", gp));
    expect(await events(order.paymentId)).toEqual(["payment.captured"]);
    expect((await events(appt.id)).filter((t) => t === "appointment.confirmed")).toHaveLength(1);
  });

  it("stores only ids, amounts and statuses: never the payer's email, phone or card details", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { gp } = await paidAtGateway(h, d, p);
    const eventId = `evt_${randomUUID()}`;
    await postWebhook(h, webhookBody("payment.captured", gp), { eventId });
    const row = await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "MOCK", eventId } } });
    const text = JSON.stringify(row);
    for (const pii of ["payer@example.test", "+919999999999", "1111", "card"]) expect(text).not.toContain(pii);
    expect(row.payload).toMatchObject({ type: "payment.captured", payment: { id: gp.id, orderId: gp.orderId, amountPaise: 50000 } });
  });

  it("an event for an order we never created is acknowledged and ignored", async () => {
    const r = await postWebhook(h, webhookBody("payment.captured", { id: "pay_unknown", orderId: "order_unknown", amountPaise: 100 }));
    expect(r.status).toBe(200);
  });

  it("unknown event types are acknowledged and recorded", async () => {
    const eventId = `evt_${randomUUID()}`;
    const r = await postWebhook(h, JSON.stringify({ event: "settlement.processed", payload: {} }), { eventId });
    expect(r.status).toBe(200);
    expect((await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "MOCK", eventId } } })).processedAt).not.toBeNull();
  });

  it("a gateway outage while processing returns 500 so the gateway retries, and the retry succeeds", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, gp } = await paidAtGateway(h, d, p);
    const body = webhookBody("payment.captured", gp);
    const eventId = `evt_${randomUUID()}`;
    h.gateway.failNext.push({ op: "fetchPayment", kind: "outage" });
    const first = await postWebhook(h, body, { eventId });
    expect(first.status).toBe(500);
    expect(JSON.stringify(first.body)).not.toMatch(/unreachable|gateway|timed out/i);
    const row = await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "MOCK", eventId } } });
    expect(row.processedAt).toBeNull();
    expect(row.lastError).toBeTruthy();
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    const retry = await postWebhook(h, body, { eventId });
    expect(retry.status).toBe(200);
    expect(retry.body.duplicate).toBe(false);
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect((await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id: row.id } })).attempts).toBe(2);
  });

  it("a payment that does not match the order is acknowledged but never applied (retrying cannot help)", async () => {
    const d = await makeDoctor(h, { fee: 70000 }), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    const order = (await startOrder(h, p, appt.id)).body.data;
    const gp = h.gateway.pay(order.orderId, { amountPaise: 5 });
    const eventId = `evt_${randomUUID()}`;
    const r = await postWebhook(h, webhookBody("payment.captured", gp), { eventId });
    expect(r.status).toBe(200);
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    const row = await h.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "MOCK", eventId } } });
    expect(row.processedAt).not.toBeNull();
    expect(row.lastError).toContain("does not match");
  });

  it("webhook and checkout callback racing for the same payment apply it exactly once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    const body = webhookBody("payment.captured", gp);
    const rs = await Promise.all([
      postWebhook(h, body), postWebhook(h, body), verify(h, p, order.orderId, gp.id), verify(h, p, order.orderId, gp.id), postWebhook(h, webhookBody("order.paid", gp)),
    ]);
    for (const r of rs) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect(await events(order.paymentId)).toEqual(["payment.captured"]);
    expect((await events(appt.id)).filter((t) => t === "appointment.confirmed")).toHaveLength(1);
    expect(await h.prisma.payment.count({ where: { appointmentId: appt.id, status: "CAPTURED" } })).toBe(1);
    await assertMoney(h, order.paymentId);
    await assertInvariants(h, d.doctor.id);
  });
});

describe("late, duplicate and orphaned payments", () => {
  const expireHold = async (appointmentId: string) => {
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: appointmentId } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await (h.app.locals.engine as { expireDueHolds(): Promise<number> }).expireDueHolds();
  };

  it("payment arriving after the hold lapsed revives the booking when the slot is still free", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    await expireHold(appt.id);
    expect((await apptRow(appt.id)).status).toBe("EXPIRED");
    await postWebhook(h, webhookBody("payment.captured", gp));
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect(await h.prisma.refund.count({ where: { paymentId: order.paymentId } })).toBe(0);
    await assertInvariants(h, d.doctor.id);
  });

  it("payment arriving after someone else took the slot is refunded in full, never double-booked", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), rival = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    await expireHold(appt.id);
    const taken = await book(h, rival.bearer, bookBody(d, at(3, "09:00")));
    expect(taken.status).toBe(201);
    await postWebhook(h, webhookBody("payment.captured", gp));
    expect((await apptRow(appt.id)).status).toBe("EXPIRED");
    expect((await apptRow(taken.body.data.id)).status).toBe("CONFIRMED");
    const refund = await h.prisma.refund.findFirstOrThrow({ where: { paymentId: order.paymentId } });
    expect(refund).toMatchObject({ amountPaise: 50000, triggerKey: "LATE_PAYMENT", status: "PROCESSED" });
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId } })).status).toBe("REFUNDED");
    await assertMoney(h, order.paymentId);
    await assertInvariants(h, d.doctor.id);
  });

  it("payment arriving after the patient cancelled the unpaid booking is refunded in full", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    expect((await act(h, p.bearer, appt.id, "cancel")).body.data.status).toBe("CANCELLED");
    await postWebhook(h, webhookBody("payment.captured", gp));
    expect((await apptRow(appt.id)).status).toBe("CANCELLED");
    expect(await h.prisma.refund.findFirstOrThrow({ where: { paymentId: order.paymentId } })).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
    await assertMoney(h, order.paymentId);
  });

  it("a second payment for an already-paid appointment is recorded as a duplicate and refunded in full", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const first = await paidBooking(h, d, p);
    // A second order for the same appointment (for example a stale checkout tab). The API would not create one, so insert it.
    const { orderId } = await h.gateway.createOrder({ amountPaise: 50000, currency: "INR", receipt: "dup", notes: {} });
    const dup = await h.prisma.payment.create({ data: { appointmentId: first.appt.id, provider: "MOCK", providerOrderId: orderId, amountPaise: 50000 } });
    const gp2 = h.gateway.pay(orderId);
    const r = await postWebhook(h, webhookBody("payment.captured", gp2));
    expect(r.status).toBe(200);
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: dup.id } })).status).toBe("REFUNDED"); // was DUPLICATE until the refund completed
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: first.order.paymentId } })).status).toBe("CAPTURED");
    expect(await h.prisma.refund.findFirstOrThrow({ where: { paymentId: dup.id } })).toMatchObject({ amountPaise: 50000, triggerKey: "DUPLICATE", status: "PROCESSED" });
    expect(await h.prisma.refund.count({ where: { paymentId: first.order.paymentId } })).toBe(0);
    expect((await apptRow(first.appt.id)).status).toBe("CONFIRMED");
    await assertMoney(h, first.order.paymentId);
    await assertMoney(h, dup.id);
  });

  it("a captured payment whose booking was never updated (crash between the two steps) is repaired by reconciliation", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidAtGateway(h, d, p);
    // Simulate the crash: money recorded as captured, appointment untouched, appliedAt never set.
    await h.prisma.payment.update({ where: { id: order.paymentId }, data: { status: "CAPTURED", providerPaymentId: gp.id, capturedAt: new Date() } });
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    await svc(h).reconcile(new Date()); // too fresh: in-flight work is left alone
    expect((await apptRow(appt.id)).status).toBe("PENDING_PAYMENT");
    expect(await svc(h).reconcile(new Date(Date.now() + 120_000))).toBeGreaterThanOrEqual(1);
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId } })).appliedAt).not.toBeNull();
    await svc(h).reconcile(new Date(Date.now() + 240_000)); // and then it is quiet for this payment
    expect((await apptRow(appt.id)).status).toBe("CONFIRMED");
    expect(await h.prisma.refund.count({ where: { paymentId: order.paymentId } })).toBe(0);
  });

  it("approval window lapsing after payment refunds in full instead of reviving the request", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    expect((await apptRow(appt.id)).status).toBe("PENDING_APPROVAL");
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: appt.id } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await (h.app.locals.engine as { expireDueHolds(): Promise<number> }).expireDueHolds();
    expect((await apptRow(appt.id)).status).toBe("EXPIRED");
    await settleAll(h);
    expect((await apptRow(appt.id)).status).toBe("EXPIRED"); // NOT revived
    expect(await h.prisma.refund.findFirstOrThrow({ where: { paymentId: order.paymentId } })).toMatchObject({ amountPaise: 50000, triggerKey: "EXPIRED", status: "PROCESSED" });
    await assertMoney(h, order.paymentId);
    await assertInvariants(h, d.doctor.id);
  });
});

describe("admin access to refunds", () => {
  it("is limited to administrators with the payment permissions", async () => {
    const p = await makePatient(h), d = await makeDoctor(h), admin = await makeAdmin(h);
    for (const who of [p, d]) {
      expect((await h.api().get("/api/v1/admin/refunds").set("Authorization", who.bearer)).status).toBe(403);
      expect((await h.api().post(`/api/v1/admin/refunds/${randomUUID()}/retry`).set("Authorization", who.bearer)).status).toBe(403);
    }
    expect((await h.api().get("/api/v1/admin/refunds")).status).toBe(401);
    const list = await h.api().get("/api/v1/admin/refunds?status=FAILED").set("Authorization", admin.bearer);
    expect(list.status).toBe(200);
    expect(await runJob(h, "payments.sync-refunds")).toBeTypeOf("number");
  });
});

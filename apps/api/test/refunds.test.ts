import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { act, at, assertInvariants, makeDoctor, makePatient } from "./engine-fixtures.js";
import { assertMoney, makeAdmin, paidAppointmentAt, paidBooking, postWebhook, refundWebhook, settleAll, svc } from "./payments-fixtures.js";

const h = makeHarness();
const strict = makeHarness({ NO_SHOW_REFUND_PERCENT: "20", LATE_CANCEL_REFUND_PERCENT: "0" });
afterAll(async () => { await h.close(); await strict.close(); });
// The database is shared with other test files, whose unprocessed outbox events would otherwise be relayed during these tests.
beforeAll(async () => { await settleAll(h, 3); await settleAll(strict, 3); });
/** How many refunds the gateway holds for one captured payment (counting by payment, so other tests cannot interfere). */
const atGateway = (gatewayPaymentId: string) => [...h.gateway.refunds.values()].filter((g) => g.paymentId === gatewayPaymentId);

const payment = (id: string) => h.prisma.payment.findUniqueOrThrow({ where: { id }, include: { refunds: true } });
const refundsOf = (paymentId: string) => h.prisma.refund.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } });
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

describe("refund amounts follow the policy, end to end", () => {
  it("doctor cancels a paid, confirmed booking → full refund, processed, payment REFUNDED", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    expect((await act(h, d.bearer, appt.id, "cancel", { reason: "Emergency" })).body.data.status).toBe("CANCELLED");
    await settleAll(h);
    const r = await refundsOf(order.paymentId);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED", triggerKey: "CANCELLED" });
    expect(r[0]!.providerRefundId).toMatch(/^rfnd_/);
    expect((await payment(order.paymentId)).status).toBe("REFUNDED");
    await assertMoney(h, order.paymentId);
  });

  it("patient cancels in time → full refund", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    const c = await act(h, p.bearer, appt.id, "cancel");
    expect(c.body.data.status).toBe("CANCELLED");
    await settleAll(h);
    expect((await refundsOf(order.paymentId))[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
  });

  it("patient cancels a CONFIRMED visit inside the free window → 50% refund, payment PARTIALLY_REFUNDED", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment: pay } = await paidAppointmentAt(h, d, p, inMinutes(60));
    const c = await act(h, p.bearer, appt.id, "cancel");
    expect(c.body.data.status).toBe("CANCELLED");
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).cancelledLate).toBe(true);
    await settleAll(h);
    expect(await refundsOf(pay.id)).toMatchObject([{ amountPaise: 25000, status: "PROCESSED" }]);
    expect((await payment(pay.id)).status).toBe("PARTIALLY_REFUNDED");
    await assertMoney(h, pay.id);
  });

  it("a late cancellation by the DOCTOR is still refunded in full", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment: pay } = await paidAppointmentAt(h, d, p, inMinutes(45));
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    expect((await refundsOf(pay.id))[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
  });

  it("withdrawing a request the doctor has not accepted yet is never 'late': full refund", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const { appt, payment: pay } = await paidAppointmentAt(h, d, p, inMinutes(60), "PENDING_APPROVAL");
    expect((await act(h, p.bearer, appt.id, "cancel")).body.data.status).toBe("CANCELLED");
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).cancelledLate).toBe(false);
    await settleAll(h);
    expect((await refundsOf(pay.id))[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
  });

  it("doctor rejects a paid request → full refund", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    expect((await act(h, d.bearer, appt.id, "reject", { reason: "Not available that day" })).body.data.status).toBe("REJECTED");
    await settleAll(h);
    expect((await refundsOf(order.paymentId))[0]).toMatchObject({ amountPaise: 50000, triggerKey: "REJECTED", status: "PROCESSED" });
  });

  it("a doctor's leave that cancels paid bookings refunds each one in full", async () => {
    const d = await makeDoctor(h), p1 = await makePatient(h), p2 = await makePatient(h);
    const a = await paidBooking(h, d, p1, 3, "09:00"), b = await paidBooking(h, d, p2, 3, "09:15");
    const leave = await h.api().post(`/api/v1/availability/doctors/${d.doctor.id}/leave`).set("Authorization", d.bearer)
      .send({ startsAt: at(3, "08:00"), endsAt: at(3, "13:30"), cancelConflicting: true });
    expect(leave.status).toBe(201);
    expect(leave.body.data.cancelled).toBe(2);
    await settleAll(h);
    for (const x of [a, b]) expect((await refundsOf(x.order.paymentId))[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
  });

  it("no-show: nothing is refunded by default and the payment stays captured", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment: pay } = await paidAppointmentAt(h, d, p, inMinutes(-10));
    expect((await act(h, d.bearer, appt.id, "no-show")).body.data.status).toBe("NO_SHOW");
    await settleAll(h);
    expect(await refundsOf(pay.id)).toHaveLength(0);
    expect((await payment(pay.id)).status).toBe("CAPTURED");
    expect(await svc(h).reconcile(inMinutes(120))).toBeGreaterThanOrEqual(0); // reconcile revisits it harmlessly
    expect(await refundsOf(pay.id)).toHaveLength(0);
  });

  it("the shares are configuration: 20% on no-show, 0% on a late cancellation", async () => {
    const d = await makeDoctor(strict), p = await makePatient(strict), q = await makePatient(strict);
    const noShow = await paidAppointmentAt(strict, d, p, inMinutes(-10), "CONFIRMED", 12345);
    await act(strict, d.bearer, noShow.appt.id, "no-show");
    const late = await paidAppointmentAt(strict, d, q, inMinutes(60), "CONFIRMED", 40000);
    await act(strict, q.bearer, late.appt.id, "cancel");
    await settleAll(strict);
    expect(await strict.prisma.refund.findFirstOrThrow({ where: { paymentId: noShow.payment.id } })).toMatchObject({ amountPaise: 2469, status: "PROCESSED" }); // floor(12345 * 20%)
    expect(await strict.prisma.refund.count({ where: { paymentId: late.payment.id } })).toBe(0);
  });

  it("pay-at-clinic bookings have nothing to refund", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const created = await h.api().post("/api/v1/appointments").set("Authorization", p.bearer).set("Idempotency-Key", randomUUID())
      .send({ doctorId: d.doctor.id, clinicId: d.clinic.id, startsAt: at(3, "10:00"), mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC" });
    await act(h, d.bearer, created.body.data.id, "cancel");
    await settleAll(h);
    expect(await h.prisma.payment.count({ where: { appointmentId: created.body.data.id } })).toBe(0);
    expect(await h.prisma.refund.count({ where: { payment: { appointmentId: created.body.data.id } } })).toBe(0);
  });
});

describe("a refund is paid exactly once", () => {
  it("many triggers at the same instant (duplicate events, parallel workers, reconcile) produce one refund and one gateway call", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidBooking(h, d, p);
    await act(h, d.bearer, appt.id, "cancel");
    h.gateway.delayMs = 60; // a slow gateway: workers genuinely overlap
    await Promise.all([
      ...Array.from({ length: 6 }, () => svc(h).handleEvent({ type: "appointment.cancelled", aggregateId: appt.id })),
      ...Array.from({ length: 3 }, () => svc(h).processDueRefunds()),
      svc(h).reconcile(inMinutes(180)),
      settleAll(h, 2),
    ]);
    h.gateway.delayMs = 0;
    await settleAll(h);
    expect(await refundsOf(order.paymentId)).toHaveLength(1);
    expect(atGateway(gp.id)).toHaveLength(1);
    expect(h.gateway.refundCallsFor.get(gp.id)).toBe(1); // money moved exactly once, not merely recorded once
    expect((await refundsOf(order.paymentId))[0]).toMatchObject({ status: "PROCESSED", attempts: 1, lastError: null });
    await assertMoney(h, order.paymentId);
  });

  it("an outbox event delivered twice does not refund twice", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidBooking(h, d, p);
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    expect(atGateway(gp.id)).toHaveLength(1);
    for (let i = 0; i < 3; i++) await svc(h).handleEvent({ type: "appointment.cancelled", aggregateId: appt.id });
    await settleAll(h);
    expect(atGateway(gp.id)).toHaveLength(1);
    expect(await refundsOf(order.paymentId)).toHaveLength(1);
  });

  it("when the gateway accepted the refund but the response was lost, the retry adopts it instead of refunding again", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidBooking(h, d, p);
    h.gateway.failNext.push({ op: "createRefund", kind: "lostResponse" });
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    let r = (await refundsOf(order.paymentId))[0]!;
    expect(r).toMatchObject({ status: "PENDING", providerRefundId: null, attempts: 1 });
    expect([...h.gateway.refunds.values()].filter((g) => g.paymentId === gp.id)).toHaveLength(1); // it DID happen at the gateway
    expect(await svc(h).executeRefund(r.id, new Date())).toBe("SKIPPED"); // backoff not yet elapsed

    expect(await svc(h).executeRefund(r.id, inMinutes(1))).toBe("DONE");
    r = (await refundsOf(order.paymentId))[0]!;
    expect(r).toMatchObject({ status: "PROCESSED", attempts: 2 });
    expect(r.providerRefundId).toBe([...h.gateway.refunds.values()].find((g) => g.paymentId === gp.id)!.id);
    expect([...h.gateway.refunds.values()].filter((g) => g.paymentId === gp.id)).toHaveLength(1);
    await assertMoney(h, order.paymentId);
  });

  it("a worker that died mid-refund is recovered after its claim lapses, without duplicating", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidBooking(h, d, p);
    // Simulate: the gateway refund was created, then the worker died before saving anything but its claim.
    await h.gateway.createRefund({ paymentId: gp.id, amountPaise: 50000, receipt: "will-be-set", notes: {} });
    await act(h, d.bearer, appt.id, "cancel");
    await svc(h).handleEvent({ type: "appointment.cancelled", aggregateId: appt.id });
    const r = (await refundsOf(order.paymentId))[0]!;
    // Re-point the gateway refund's receipt at our row, as it would have been, and mimic a dead claimer.
    const g = [...h.gateway.refunds.values()].find((x) => x.paymentId === gp.id)!;
    g.receipt = r.id;
    await h.prisma.refund.update({ where: { id: r.id }, data: { status: "PENDING", providerRefundId: null, attempts: 1, lockedUntil: inMinutes(2), nextAttemptAt: new Date() } });
    expect(await svc(h).executeRefund(r.id, new Date())).toBe("SKIPPED"); // still claimed by the (presumed live) worker
    expect(await svc(h).executeRefund(r.id, inMinutes(3))).toBe("DONE"); // claim expired
    expect((await refundsOf(order.paymentId))[0]).toMatchObject({ status: "PROCESSED", providerRefundId: g.id });
    expect([...h.gateway.refunds.values()].filter((x) => x.paymentId === gp.id)).toHaveLength(1);
  });

  it("a gateway outage delays the refund with backoff, then it goes through; the booking itself is unaffected", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    h.gateway.failNext.push({ op: "createRefund", kind: "outage" }, { op: "createRefund", kind: "outage" });
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    let r = (await refundsOf(order.paymentId))[0]!;
    expect(r).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(r.lastError).toContain("unreachable");
    expect(r.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(await svc(h).processDueRefunds(new Date())).toBe(0); // not due
    expect(await svc(h).processDueRefunds(inMinutes(1))).toBe(1); // second outage
    expect(await svc(h).processDueRefunds(inMinutes(5))).toBe(1); // recovers
    r = (await refundsOf(order.paymentId))[0]!;
    expect(r).toMatchObject({ status: "PROCESSED", attempts: 3, lastError: null });
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("CANCELLED");
    await assertMoney(h, order.paymentId);
  });

  it("when the gateway keeps failing the refund is marked FAILED, flagged for operators, and an admin can retry it safely", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), admin = await makeAdmin(h);
    const { appt, order } = await paidBooking(h, d, p);
    for (let i = 0; i < 8; i++) h.gateway.failNext.push({ op: "createRefund", kind: "outage" });
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    for (let i = 1; i <= 7; i++) await svc(h).processDueRefunds(inMinutes(20 * i));
    const failed = (await refundsOf(order.paymentId))[0]!;
    expect(failed).toMatchObject({ status: "FAILED", attempts: 8 });
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: failed.id, type: "refund.failed" } })).toBe(1);
    expect((await payment(order.paymentId)).status).toBe("CAPTURED"); // money is still with us and visible as unrefunded

    const list = await h.api().get("/api/v1/admin/refunds?status=FAILED").set("Authorization", admin.bearer);
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(failed.id);
    expect(JSON.stringify(list.body)).not.toMatch(/@|providerRefundId|payer/);

    const retry = await h.api().post(`/api/v1/admin/refunds/${failed.id}/retry`).set("Authorization", admin.bearer);
    expect(retry.status).toBe(200);
    expect(retry.body.data.status).toBe("PROCESSED");
    expect(await h.prisma.auditLog.count({ where: { action: "refund.retry", entityId: failed.id, actorId: admin.user.id } })).toBe(1);
    await assertMoney(h, order.paymentId);

    const again = await h.api().post(`/api/v1/admin/refunds/${failed.id}/retry`).set("Authorization", admin.bearer);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("NOT_RETRYABLE");
  });

  it("a refund the gateway rejects outright fails immediately; a retry after the cause is fixed pays out once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), admin = await makeAdmin(h);
    const { appt, order } = await paidBooking(h, d, p);
    h.gateway.failNext.push({ op: "createRefund", kind: "reject" });
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    const r = (await refundsOf(order.paymentId))[0]!;
    expect(r).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(r.lastError).toContain("rejected");
    const fixed = await h.api().post(`/api/v1/admin/refunds/${r.id}/retry`).set("Authorization", admin.bearer);
    expect(fixed.body.data.status).toBe("PROCESSED");
    expect([...h.gateway.refunds.values()].filter((g) => g.paymentId === order.paymentId || g.receipt === r.id)).toHaveLength(1);
    await assertMoney(h, order.paymentId);
  });
});

describe("refund status from the gateway", () => {
  const seedPending = async (opts: { providerRefundId?: string | null } = {}) => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment: pay, gp } = await paidAppointmentAt(h, d, p, at(5, "09:00"));
    const row = await h.prisma.refund.create({ data: { paymentId: pay.id, amountPaise: 50000, triggerKey: "MANUAL", reason: "MANUAL", providerRefundId: opts.providerRefundId === undefined ? `rfnd_${randomUUID().slice(0, 10)}` : opts.providerRefundId } });
    return { d, p, appt, pay, gp, row };
  };

  it("refund.processed (matched by gateway id) completes the refund and the payment", async () => {
    const { pay, row, gp } = await seedPending();
    const r = await postWebhook(h, refundWebhook("refund.processed", { id: row.providerRefundId!, paymentId: gp.id, amountPaise: 50000, status: "processed" }));
    expect(r.status).toBe(200);
    expect((await refundsOf(pay.id))[0]!.status).toBe("PROCESSED");
    expect((await payment(pay.id)).status).toBe("REFUNDED");
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: row.id, type: "refund.processed" } })).toBe(1);
  });

  it("refund.processed is matched by our receipt when the gateway id was never saved", async () => {
    const { pay, row, gp } = await seedPending({ providerRefundId: null });
    await postWebhook(h, refundWebhook("refund.processed", { id: "rfnd_fromgateway", paymentId: gp.id, amountPaise: 50000, status: "processed", receipt: row.id }));
    expect(await refundsOf(pay.id)).toMatchObject([{ status: "PROCESSED", providerRefundId: "rfnd_fromgateway" }]);
  });

  it("refund.failed marks the refund FAILED for operators; a stale failure never undoes a processed refund", async () => {
    const a = await seedPending();
    await postWebhook(h, refundWebhook("refund.failed", { id: a.row.providerRefundId!, paymentId: a.gp.id, amountPaise: 50000, status: "failed" }));
    expect((await refundsOf(a.pay.id))[0]!.status).toBe("FAILED");
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: a.row.id, type: "refund.failed" } })).toBe(1);

    const b = await seedPending();
    await postWebhook(h, refundWebhook("refund.processed", { id: b.row.providerRefundId!, paymentId: b.gp.id, amountPaise: 50000, status: "processed" }));
    await postWebhook(h, refundWebhook("refund.failed", { id: b.row.providerRefundId!, paymentId: b.gp.id, amountPaise: 50000, status: "failed" }));
    expect((await refundsOf(b.pay.id))[0]!.status).toBe("PROCESSED");
  });

  it("a refund the system did not make is ignored", async () => {
    const r = await postWebhook(h, refundWebhook("refund.processed", { id: "rfnd_foreign", paymentId: "pay_foreign", amountPaise: 100, status: "processed", receipt: randomUUID() }));
    expect(r.status).toBe(200);
  });

  it("the sync job asks the gateway about refunds that stay pending, and leaves unfinished ones alone", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order, gp } = await paidBooking(h, d, p);
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    const row = (await refundsOf(order.paymentId))[0]!;
    // Rewind our side: the gateway accepted the refund but it is still pending there.
    await h.prisma.refund.update({ where: { id: row.id }, data: { status: "PENDING" } });
    await h.prisma.payment.update({ where: { id: order.paymentId }, data: { status: "CAPTURED" } });
    const g = h.gateway.refunds.get(row.providerRefundId!)!;
    g.status = "pending";
    expect(await svc(h).syncPendingRefunds(inMinutes(30))).toBe(0);
    expect((await refundsOf(order.paymentId))[0]!.status).toBe("PENDING");
    g.status = "processed";
    expect(await svc(h).syncPendingRefunds(inMinutes(60))).toBe(1);
    expect((await refundsOf(order.paymentId))[0]!.status).toBe("PROCESSED");
    expect((await payment(order.paymentId)).status).toBe("REFUNDED");
    expect(gp.id).toBeTruthy();
  });
});

describe("money invariants under concurrency", () => {
  it("a dozen paid bookings cancelled while every worker and duplicate event fires: each refunded exactly once, in full", async () => {
    const d = await makeDoctor(h);
    const slots = ["09:00", "09:15", "09:30", "09:45", "10:00", "10:15", "10:30", "10:45", "11:00", "11:15", "11:30", "11:45"];
    const bookings = [];
    for (const [i, s] of slots.entries()) bookings.push(await paidBooking(h, d, await makePatient(h), 4 + (i % 2), s));
    await Promise.all(bookings.flatMap((b) => [
      act(h, d.bearer, b.appt.id, "cancel"),
      svc(h).handleEvent({ type: "appointment.cancelled", aggregateId: b.appt.id }),
      svc(h).processDueRefunds(),
      settleAll(h, 2),
    ]));
    await settleAll(h, 6);
    for (const b of bookings) {
      const r = await refundsOf(b.order.paymentId);
      expect(r, b.appt.id).toHaveLength(1);
      expect(r[0]).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
      await assertMoney(h, b.order.paymentId);
    }
    await assertInvariants(h, d.doctor.id);
  });

  it("two refunds of one payment finishing at the same moment still leave the payment REFUNDED", async () => {
    h.gateway.delayMs = 50; // both gateway calls are in flight together
    try {
      for (let round = 0; round < 5; round++) {
        const d = await makeDoctor(h), p = await makePatient(h);
        const { payment: pay } = await paidAppointmentAt(h, d, p, at(7, "09:00"));
        await Promise.all([svc(h).requestRefund(pay.id, "PART_A", () => 30000), svc(h).requestRefund(pay.id, "PART_B", () => 50000)]);
        await settleAll(h);
        expect((await payment(pay.id)).status, `round ${round}`).toBe("REFUNDED");
        await assertMoney(h, pay.id);
      }
    } finally { h.gateway.delayMs = 0; }
  });

  it("refund requests can never exceed the amount paid, whatever the targets", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { payment: pay } = await paidAppointmentAt(h, d, p, at(6, "09:00"));
    const reqs = await Promise.all([
      svc(h).requestRefund(pay.id, "A", () => 30000), svc(h).requestRefund(pay.id, "B", () => 30000), svc(h).requestRefund(pay.id, "C", () => 999_999_999),
      svc(h).requestRefund(pay.id, "D", () => 50000), svc(h).requestRefund(pay.id, "E", () => -5),
    ]);
    const rows = await refundsOf(pay.id);
    expect(rows.reduce((n, r) => n + r.amountPaise, 0)).toBeLessThanOrEqual(50000);
    expect(reqs.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    await settleAll(h);
    await assertMoney(h, pay.id);
  });
});

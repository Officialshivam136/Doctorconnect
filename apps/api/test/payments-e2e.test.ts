import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeHarness } from "./helpers.js";
import { act, at, assertInvariants, book, bookBody, makeDoctor, makePatient } from "./engine-fixtures.js";
import { assertMoney, onlineBooking, paidAppointmentAt, paidAtGateway, paidBooking, postWebhook, settleAll, startOrder, svc, verify, webhookBody } from "./payments-fixtures.js";
import { eventDispatcher } from "../src/jobs.js";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import type { OutboxService } from "../src/modules/outbox/outbox.service.js";

const h = makeHarness({ PLATFORM_COMMISSION_BPS: "1000" });
afterAll(() => h.close());
beforeAll(() => settleAll(h, 3));

const mail = async (userId: string) => h.notifier.to((await h.prisma.user.findUniqueOrThrow({ where: { id: userId } })).email!).map((m) => m.subject);

describe("the whole journey, through HTTP and the background jobs only", () => {
  it("book → pay → webhook → confirmed → doctor cancels → refund → everyone is told, in order, once", async () => {
    const d = await makeDoctor(h, { fee: 120000 }), p = await makePatient(h);
    h.notifier.sent.length = 0;

    const appt = await onlineBooking(h, d, p, 3, "09:00");
    expect(appt.status).toBe("PENDING_PAYMENT");
    const order = (await startOrder(h, p, appt.id)).body.data;
    expect(order.amountPaise).toBe(120000);
    const gp = h.gateway.pay(order.orderId);

    // Razorpay's webhook arrives before the browser calls back.
    expect((await postWebhook(h, webhookBody("payment.captured", gp))).status).toBe(200);
    expect((await verify(h, p, order.orderId, gp.id)).body.data.appointmentStatus).toBe("CONFIRMED");
    await settleAll(h);
    expect(await mail(p.user.id)).toEqual(expect.arrayContaining(["Your appointment is confirmed", "Payment received"]));
    expect(await mail(d.user.id)).toEqual(["New appointment booked"]);

    expect((await act(h, d.bearer, appt.id, "cancel", { reason: "Emergency" })).status).toBe(200);
    await settleAll(h);
    const status = (await h.api().get(`/api/v1/payments/appointments/${appt.id}`).set("Authorization", p.bearer)).body.data;
    expect(status.appointmentStatus).toBe("CANCELLED");
    expect(status.payments[0]).toMatchObject({ status: "REFUNDED", amountPaise: 120000, refundedPaise: 120000 });
    const subjects = await mail(p.user.id);
    expect(subjects).toEqual(expect.arrayContaining(["Your appointment was cancelled", "Your refund was processed"]));
    expect(subjects.filter((s) => s === "Payment received")).toHaveLength(1);
    expect(subjects.filter((s) => s === "Your refund was processed")).toHaveLength(1);
    await assertMoney(h, order.paymentId);
    await assertInvariants(h, d.doctor.id);

    // Running everything again changes nothing.
    const sent = h.notifier.sent.length, refunds = await h.prisma.refund.count();
    await settleAll(h, 3);
    expect(h.notifier.sent.length).toBe(sent);
    expect(await h.prisma.refund.count()).toBe(refunds);
  });

  it("the payment API is not an appointment-state API: nothing but the server can confirm a booking", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const appt = await onlineBooking(h, d, p);
    for (const path of [`/api/v1/appointments/${appt.id}/confirm`, `/api/v1/appointments/${appt.id}/pay`, `/api/v1/payments/${appt.id}/confirm`, `/api/v1/payments/confirm`]) {
      expect((await h.api().post(path).set("Authorization", p.bearer).send({ status: "CONFIRMED", paid: true })).status, path).toBe(404);
    }
    const patch = await h.api().patch(`/api/v1/appointments/${appt.id}`).set("Authorization", p.bearer).send({ status: "CONFIRMED" });
    expect(patch.status).toBe(404);
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("PENDING_PAYMENT");
  });
});

describe("the event dispatcher", () => {
  it("a consumer that fails keeps the event for retry; the consumers that already ran do not repeat their effects", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, order } = await paidBooking(h, d, p);
    await settleAll(h);
    await act(h, d.bearer, appt.id, "cancel");

    const notifications = h.app.locals.notifications as NotificationsService;
    const outbox = h.app.locals.outbox as OutboxService;
    const real = notifications.handleEvent.bind(notifications);
    const spy = vi.spyOn(notifications, "handleEvent").mockImplementationOnce(async () => { throw new Error("template service down"); });
    const dispatch = eventDispatcher({ payments: svc(h), notifications });

    const now = new Date();
    await outbox.relayOnce(dispatch, 500, now);
    const ev = await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: appt.id, type: "appointment.cancelled" } });
    expect(ev).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(ev.lastError).toBe("template service down");
    const refundsAfterFirst = await h.prisma.refund.findMany({ where: { paymentId: order.paymentId } });
    expect(refundsAfterFirst).toHaveLength(1); // the payments consumer ran before the failure

    await outbox.relayOnce(dispatch, 500, new Date(now.getTime() + 10_000));
    expect((await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("PUBLISHED");
    expect(await h.prisma.refund.findMany({ where: { paymentId: order.paymentId } })).toHaveLength(1); // still one
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    expect(real).toBeTypeOf("function");
    await settleAll(h);
    await assertMoney(h, order.paymentId);
  });
});

describe("settlement ledger", () => {
  it("records gross, commission and net in integer paise when a visit completes, once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const { appt, payment } = await paidAppointmentAt(h, d, p, at(5, "09:00"), "CONFIRMED", 33333);
    await h.prisma.appointment.update({ where: { id: appt.id }, data: { status: "COMPLETED" } });
    for (let i = 0; i < 3; i++) await svc(h).handleEvent({ type: "appointment.completed", aggregateId: appt.id });
    const rows = await h.prisma.providerSettlement.findMany({ where: { paymentId: payment.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ doctorId: d.doctor.id, grossPaise: 33333, commissionPaise: 3333, netPaise: 30000, status: "PENDING" }); // floor(10%)
    expect(rows[0]!.commissionPaise + rows[0]!.netPaise).toBe(rows[0]!.grossPaise);
    expect((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).commissionPaise).toBe(3333);
  });

  it("pay-at-clinic visits create no ledger entry, and the default commission is zero", async () => {
    const free = makeHarness();
    try {
      const d = await makeDoctor(free), p = await makePatient(free);
      const b = await book(free, p.bearer, bookBody(d, at(3, "09:00")));
      await free.prisma.appointment.update({ where: { id: b.body.data.id }, data: { status: "COMPLETED" } });
      await (free.app.locals.payments as ReturnType<typeof svc>).handleEvent({ type: "appointment.completed", aggregateId: b.body.data.id });
      expect(await free.prisma.providerSettlement.count({ where: { payment: { appointmentId: b.body.data.id } } })).toBe(0);
      const { appt, payment } = await paidAppointmentAt(free, d, p, at(5, "09:00"));
      await free.prisma.appointment.update({ where: { id: appt.id }, data: { status: "COMPLETED" } });
      await (free.app.locals.payments as ReturnType<typeof svc>).handleEvent({ type: "appointment.completed", aggregateId: appt.id });
      expect(await free.prisma.providerSettlement.findFirstOrThrow({ where: { paymentId: payment.id } })).toMatchObject({ commissionPaise: 0, netPaise: 50000 });
    } finally { await free.close(); }
  });
});

describe("races between payment, expiry and other patients", () => {
  const sweep = () => (h.app.locals.engine as { expireDueHolds(): Promise<number> }).expireDueHolds();

  it("a payment landing at the instant the hold expires ends in exactly one consistent state, every time", async () => {
    const d = await makeDoctor(h);
    for (let round = 0; round < 6; round++) {
      const p = await makePatient(h);
      const slot = ["09:00", "09:15", "09:30", "09:45", "10:00", "10:15"][round]!;
      const { appt, order, gp } = await paidAtGateway(h, d, p, 3, slot);
      await h.prisma.slotReservation.updateMany({ where: { appointment: { id: appt.id } }, data: { holdExpiresAt: new Date(Date.now() - 500) } });
      await Promise.all([
        postWebhook(h, webhookBody("payment.captured", gp)),
        verify(h, p, order.orderId, gp.id),
        sweep(), sweep(),
        h.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${new Date(at(3, "09:00").getTime() + 19_800_000).toISOString().slice(0, 10)}`),
      ]);
      await settleAll(h);
      const a = await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } });
      const pay = await h.prisma.payment.findUniqueOrThrow({ where: { id: order.paymentId }, include: { refunds: true } });
      if (a.status === "CONFIRMED") {
        expect(pay.status, `round ${round}`).toBe("CAPTURED");
        expect(pay.refunds, `round ${round}`).toHaveLength(0);
      } else {
        expect(a.status, `round ${round}`).toBe("EXPIRED");
        expect(pay.status, `round ${round}`).toBe("REFUNDED");
        expect(pay.refunds).toHaveLength(1);
      }
      await assertMoney(h, order.paymentId);
      await assertInvariants(h, d.doctor.id);
    }
  });

  it("a lapsed paid slot contested by another patient: one of them gets it, the other gets a clean 409 or a full refund, never both", async () => {
    const d = await makeDoctor(h);
    for (let round = 0; round < 5; round++) {
      const p = await makePatient(h), rival = await makePatient(h);
      const slot = ["11:00", "11:15", "11:30", "11:45", "12:00"][round]!;
      const { appt, order, gp } = await paidAtGateway(h, d, p, 4, slot);
      await h.prisma.slotReservation.updateMany({ where: { appointment: { id: appt.id } }, data: { holdExpiresAt: new Date(Date.now() - 500) } });
      const [, , rivalRes] = await Promise.all([
        postWebhook(h, webhookBody("payment.captured", gp)),
        sweep(),
        book(h, rival.bearer, bookBody(d, at(4, slot))),
      ]);
      await settleAll(h);
      const paid = await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } });
      const rivalWon = rivalRes.status === 201;
      const holders = await h.prisma.appointment.count({ where: { doctorId: d.doctor.id, startsAt: at(4, slot), status: { in: ["CONFIRMED", "PENDING_PAYMENT", "PENDING_APPROVAL"] } } });
      expect(holders, `round ${round}`).toBe(1);
      if (rivalWon) {
        expect(paid.status, `round ${round}`).toBe("EXPIRED");
        expect(await h.prisma.refund.findFirstOrThrow({ where: { paymentId: order.paymentId } }), `round ${round}`).toMatchObject({ amountPaise: 50000, status: "PROCESSED" });
      } else {
        expect(rivalRes.status, `round ${round}`).toBe(409);
        expect(paid.status, `round ${round}`).toBe("CONFIRMED");
        expect(await h.prisma.refund.count({ where: { paymentId: order.paymentId } }), `round ${round}`).toBe(0);
      }
      await assertMoney(h, order.paymentId);
      await assertInvariants(h, d.doctor.id);
    }
  });
});

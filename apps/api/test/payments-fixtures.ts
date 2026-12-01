import { randomUUID } from "node:crypto";
import type { Job } from "../src/platform/jobs.js";
import type { PaymentsService } from "../src/modules/payments/payments.service.js";
import { at, book, bookBody, insertAppt, makeDoctor, makePatient, mint, type H } from "./engine-fixtures.js";
import { seedUser } from "./helpers.js";

export type Doc = Awaited<ReturnType<typeof makeDoctor>>;
export type Pat = Awaited<ReturnType<typeof makePatient>>;

export const svc = (h: H) => h.app.locals.payments as PaymentsService;
export const runJob = async (h: H, name: string) => { const j = (h.app.locals.jobs as Job[]).find((x) => x.name === name); if (!j) throw new Error(`no job ${name}`); return j.run(); };
/** Run the background duties until the system is quiet: events relayed, refunds sent, notifications delivered. */
export async function settleAll(h: H, rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await runJob(h, "outbox.relay");
    await runJob(h, "payments.process-refunds");
    await (h.app.locals.notifications as { deliverDue(now: Date, batch: number): Promise<unknown> }).deliverDue(new Date(), 1000); // big batch: the shared test DB can hold other tests' queued mail
  }
}

/** A booking that needs online payment: PENDING_PAYMENT (instant doctor) or, after payment, PENDING_APPROVAL (request doctor). */
export async function onlineBooking(h: H, d: Doc, p: Pat, dayOffset = 3, hhmm = "09:00", over: Record<string, unknown> = {}) {
  const r = await book(h, p.bearer, bookBody(d, at(dayOffset, hhmm), { paymentMode: "ONLINE", ...over }));
  if (r.status !== 201) throw new Error(`booking failed: ${JSON.stringify(r.body)}`);
  return r.body.data as { id: string; status: string; feePaise: number; holdExpiresAt: string };
}

export const startOrder = (h: H, p: Pat, appointmentId: string) =>
  h.api().post("/api/v1/payments/orders").set("Authorization", p.bearer).send({ appointmentId });

export const verify = (h: H, p: Pat, orderId: string, paymentId: string, signature = h.gateway.checkoutSignature(orderId, paymentId)) =>
  h.api().post("/api/v1/payments/verify").set("Authorization", p.bearer).send({ orderId, paymentId, signature });

/** What Razorpay would POST to us. Includes personal payer data on purpose: the system must not keep it. */
export function webhookBody(event: string, gp: { id: string; orderId: string; amountPaise: number; currency?: string; status?: string }, extra: object = {}) {
  return JSON.stringify({
    event,
    payload: { payment: { entity: { id: gp.id, order_id: gp.orderId, amount: gp.amountPaise, currency: gp.currency ?? "INR", status: gp.status ?? "captured", email: "payer@example.test", contact: "+919999999999", card: { last4: "1111" } } }, ...extra },
  });
}
export function postWebhook(h: H, body: string, o: { eventId?: string | null; signature?: string | null } = {}) {
  let r = h.api().post("/api/v1/webhooks/razorpay").set("Content-Type", "application/json");
  const sig = o.signature === undefined ? h.gateway.signWebhook(body) : o.signature;
  if (sig !== null) r = r.set("x-razorpay-signature", sig);
  const id = o.eventId === undefined ? `evt_${randomUUID()}` : o.eventId;
  if (id !== null) r = r.set("x-razorpay-event-id", id);
  return r.send(body);
}
export const refundWebhook = (event: string, r: { id: string; paymentId: string; amountPaise: number; status: string; receipt?: string }) =>
  JSON.stringify({ event, payload: { refund: { entity: { id: r.id, payment_id: r.paymentId, amount: r.amountPaise, status: r.status, receipt: r.receipt ?? null } } } });

/** Book, create the order, and have the customer pay (the gateway side only: nothing has reached our server yet). */
export async function paidAtGateway(h: H, d: Doc, p: Pat, dayOffset = 3, hhmm = "09:00") {
  const appt = await onlineBooking(h, d, p, dayOffset, hhmm);
  const order = (await startOrder(h, p, appt.id)).body.data as { orderId: string; paymentId: string; amountPaise: number };
  const gp = h.gateway.pay(order.orderId);
  return { appt, order, gp };
}
/** The full happy path through HTTP: booked, ordered, paid, verified. */
export async function paidBooking(h: H, d: Doc, p: Pat, dayOffset = 3, hhmm = "09:00") {
  const x = await paidAtGateway(h, d, p, dayOffset, hhmm);
  const v = await verify(h, p, x.order.orderId, x.gp.id);
  if (v.status !== 200) throw new Error(`verify failed: ${JSON.stringify(v.body)}`);
  return x;
}

/**
 * A CONFIRMED online-paid appointment at an arbitrary time (including soon or past), with a captured, applied payment,
 * built directly in the database so tests can reach time-dependent policy edges without waiting.
 */
export async function paidAppointmentAt(h: H, d: Doc, p: Pat, startsAt: Date, status: "CONFIRMED" | "PENDING_APPROVAL" = "CONFIRMED", feePaise = 50000) {
  const appt = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt, status, paymentMode: "ONLINE", feePaise, holdExpiresAt: status === "PENDING_APPROVAL" ? new Date(Date.now() + 86_400_000) : null });
  const { orderId } = await h.gateway.createOrder({ amountPaise: feePaise, currency: "INR", receipt: appt.id, notes: {} });
  const gp = h.gateway.pay(orderId);
  const payment = await h.prisma.payment.create({
    data: { appointmentId: appt.id, provider: "MOCK", providerOrderId: orderId, providerPaymentId: gp.id, amountPaise: feePaise, status: "CAPTURED", capturedAt: new Date(), appliedAt: new Date() },
  });
  return { appt, payment, gp };
}

export async function makeAdmin(h: H) {
  const { user } = await seedUser(h.prisma, "PLATFORM_ADMIN");
  return { user, bearer: await mint(h, user.id, "PLATFORM_ADMIN") };
}

/** Money invariants that must hold after ANY sequence of events for a payment. */
export async function assertMoney(h: H, paymentId: string) {
  const { expect } = await import("vitest");
  const pay = await h.prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { refunds: true } });
  const live = pay.refunds.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountPaise, 0);
  expect(live, "refunds exceed the amount paid").toBeLessThanOrEqual(pay.amountPaise);
  for (const r of pay.refunds) { expect(Number.isInteger(r.amountPaise)).toBe(true); expect(r.amountPaise).toBeGreaterThan(0); }
  const processed = pay.refunds.filter((r) => r.status === "PROCESSED").reduce((n, r) => n + r.amountPaise, 0);
  if (processed >= pay.amountPaise) expect(pay.status).toBe("REFUNDED");
  else if (processed > 0 && pay.status !== "DUPLICATE") expect(pay.status).toBe("PARTIALLY_REFUNDED");
  // The gateway agrees with us about how much it refunded for this payment.
  if (pay.providerPaymentId) {
    const atGateway = [...h.gateway.refunds.values()].filter((g) => g.paymentId === pay.providerPaymentId && g.status !== "failed").reduce((n, g) => n + g.amountPaise, 0);
    expect(atGateway, "gateway refunded more than we recorded as owed").toBeLessThanOrEqual(pay.amountPaise);
  }
  const captured = await h.prisma.payment.count({ where: { appointmentId: pay.appointmentId, status: "CAPTURED" } });
  expect(captured, "more than one captured payment for an appointment").toBeLessThanOrEqual(1);
}

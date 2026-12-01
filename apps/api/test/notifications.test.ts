import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { TEMPLATE_NAMES, formatWhen, render, type Vars } from "../src/modules/notifications/templates.js";
import { makeHarness } from "./helpers.js";
import { act, at, book, bookBody, insertAppt, makeDoctor, makePatient } from "./engine-fixtures.js";
import { paidBooking, runJob, settleAll } from "./payments-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const notif = () => h.app.locals.notifications as NotificationsService;
beforeAll(async () => { await settleAll(h, 3); h.notifier.sent.length = 0; }); // leave nothing from other files behind

/** Delivery rows (email/SMS). The in-app inbox rows are covered in inbox.test.ts. */
const forUser = (userId: string) => h.prisma.notification.findMany({ where: { userId, channel: { not: "IN_APP" } }, orderBy: { createdAt: "asc" } });
const emailOf = async (userId: string) => (await h.prisma.user.findUniqueOrThrow({ where: { id: userId } })).email!;
const mailTo = async (userId: string) => h.notifier.to(await emailOf(userId));

describe("who is told what", () => {
  it("instant booking: patient gets 'confirmed', doctor gets 'new appointment'", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template)).toEqual(["appointment_confirmed"]);
    expect((await forUser(d.user.id)).map((n) => n.template)).toEqual(["appointment_new"]);
    const mail = (await mailTo(p.user.id))[0]!;
    expect(mail.subject).toBe("Your appointment is confirmed");
    expect(mail.text).toContain(d.doctor.displayName);
    expect(mail.text).toContain(d.clinic.name);
    expect(r.status).toBe(201);
  });

  it("request mode: patient is told the request was sent; doctor is asked to respond; approval tells only the patient", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template)).toEqual(["appointment_request_sent"]);
    expect((await forUser(d.user.id)).map((n) => n.template)).toEqual(["appointment_request_received"]);
    await act(h, d.bearer, r.body.data.id, "approve");
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template)).toEqual(["appointment_request_sent", "appointment_confirmed"]);
    expect((await forUser(d.user.id)).map((n) => n.template)).toEqual(["appointment_request_received"]); // the doctor already knows
  });

  it("cancellation tells the OTHER party: patient cancels → doctor told; doctor cancels → patient told", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), q = await makePatient(h);
    const a = await book(h, p.bearer, bookBody(d, at(3, "09:00"))), b = await book(h, q.bearer, bookBody(d, at(3, "09:15")));
    await settleAll(h);
    await act(h, p.bearer, a.body.data.id, "cancel");
    await act(h, d.bearer, b.body.data.id, "cancel", { reason: "Unwell" });
    await settleAll(h);
    expect((await forUser(d.user.id)).map((n) => n.template)).toContain("appointment_cancelled_by_patient");
    expect((await forUser(p.user.id)).map((n) => n.template)).not.toContain("appointment_cancelled_by_provider"); // the canceller is not told
    expect((await forUser(q.user.id)).map((n) => n.template)).toContain("appointment_cancelled_by_provider");
    const note = (await mailTo(q.user.id)).find((m) => m.subject === "Your appointment was cancelled")!;
    expect(note.text).not.toContain("Unwell"); // the doctor's private reason is not forwarded
  });

  it("rejection and request expiry tell the patient; an abandoned unpaid hold lapsing stays silent", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h), q = await makePatient(h);
    const a = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await act(h, d.bearer, a.body.data.id, "reject", { reason: "Not available" });
    const b = await book(h, q.bearer, bookBody(d, at(3, "09:15")));
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: b.body.data.id } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await (h.app.locals.engine as { expireDueHolds(): Promise<number> }).expireDueHolds();
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template)).toContain("appointment_rejected");
    expect((await forUser(q.user.id)).map((n) => n.template)).toContain("appointment_request_expired");

    const d2 = await makeDoctor(h), r = await makePatient(h);
    const unpaid = await book(h, r.bearer, bookBody(d2, at(3, "09:00"), { paymentMode: "ONLINE" }));
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: unpaid.body.data.id } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await (h.app.locals.engine as { expireDueHolds(): Promise<number> }).expireDueHolds();
    await settleAll(h);
    expect(await forUser(r.user.id)).toHaveLength(0);
  });

  it("reschedule tells the other party, with the old and new times", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await settleAll(h);
    const mv = await h.api().post(`/api/v1/appointments/${a.body.data.id}/reschedule`).set("Authorization", d.bearer).set("Idempotency-Key", randomUUID()).send({ startsAt: at(3, "10:00") });
    expect(mv.status).toBe(200);
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template)).toContain("appointment_rescheduled");
    const mail = (await mailTo(p.user.id)).find((m) => m.subject === "Your appointment time changed")!;
    expect(mail.text).toContain(formatWhen(at(3, "09:00").toISOString(), "Asia/Kolkata"));
    expect(mail.text).toContain(formatWhen(at(3, "10:00").toISOString(), "Asia/Kolkata"));
  });

  it("online payment and refund: receipt, then refund notices with amounts", async () => {
    const d = await makeDoctor(h, { fee: 75050 }), p = await makePatient(h);
    const { appt } = await paidBooking(h, d, p);
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.template).sort()).toEqual(["appointment_confirmed", "payment_received"]);
    expect((await mailTo(p.user.id)).find((m) => m.subject === "Payment received")!.text).toContain("Rs 750.50");
    await act(h, d.bearer, appt.id, "cancel");
    await settleAll(h);
    const templates = (await forUser(p.user.id)).map((n) => n.template);
    expect(templates).toContain("appointment_cancelled_by_provider");
    expect(templates).toContain("refund_processed");
    expect((await mailTo(p.user.id)).find((m) => m.subject === "Your refund was processed")!.text).toContain("Rs 750.50");
  });
});

describe("delivery guarantees", () => {
  it("enqueueing is idempotent: the same event handled again creates nothing new", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    const ev = await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: r.body.data.id, type: "appointment.confirmed" } });
    const msg = { id: ev.id, type: ev.type, aggregateId: ev.aggregateId, payload: ev.payload, attempts: 0, createdAt: ev.createdAt };
    const first = await notif().handleEvent(msg);
    const again = await Promise.all([notif().handleEvent(msg), notif().handleEvent(msg), notif().handleEvent(msg)]);
    expect(first).toBe(2);
    expect(again).toEqual([0, 0, 0]);
    expect(await forUser(p.user.id)).toHaveLength(1);
  });

  it("each notification is sent exactly once even with many workers", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await runJob(h, "outbox.relay");
    h.notifier.sent.length = 0;
    await Promise.all(Array.from({ length: 6 }, () => notif().deliverDue()));
    await Promise.all(Array.from({ length: 6 }, () => notif().deliverDue()));
    expect(await mailTo(p.user.id)).toHaveLength(1);
    expect(await mailTo(d.user.id)).toHaveLength(1);
    expect((await forUser(p.user.id))[0]).toMatchObject({ status: "SENT", attempts: 1 });
  });

  it("provider failures are retried with growing delays, then delivered; permanent failure ends as DEAD", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await runJob(h, "outbox.relay");
    const mine = async () => (await forUser(p.user.id))[0]!;
    h.notifier.failNext = 2;
    // Only this user's rows matter; deliver everything due and look at ours.
    await notif().deliverDue(new Date(), 200);
    let n = await mine();
    expect(n).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(n.lastError).not.toMatch(/@/); // never keeps the recipient address in the error
    expect(n.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    await notif().deliverDue(new Date(), 200); // not due yet
    expect((await mine()).attempts).toBe(1);
    await notif().deliverDue(new Date(Date.now() + 60_000), 200);
    n = await mine();
    expect(n.attempts).toBeGreaterThanOrEqual(2);
    h.notifier.failNext = 0;
    await notif().deliverDue(new Date(Date.now() + 3_600_000), 200);
    expect((await mine()).status).toBe("SENT");

    // A recipient that can never be reached is given up on, not retried for ever.
    const d2 = await makeDoctor(h), q = await makePatient(h);
    await book(h, q.bearer, bookBody(d2, at(3, "09:00")));
    await runJob(h, "outbox.relay");
    h.notifier.failNext = 1000;
    for (let i = 0; i < 8; i++) await notif().deliverDue(new Date(Date.now() + (i + 1) * 3_600_000), 200);
    h.notifier.failNext = 0;
    expect((await forUser(q.user.id))[0]).toMatchObject({ status: "DEAD", attempts: 6 });
  });

  it("a blocked or deleted recipient is skipped at enqueue and at delivery", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await runJob(h, "outbox.relay");
    await h.prisma.user.update({ where: { id: p.user.id }, data: { status: "SUSPENDED" } });
    await notif().deliverDue(new Date(), 200);
    expect((await forUser(p.user.id))[0]).toMatchObject({ status: "DEAD", lastError: "recipient unavailable" });
    expect(await mailTo(p.user.id)).toHaveLength(0);

    const d2 = await makeDoctor(h), q = await makePatient(h);
    await h.prisma.user.update({ where: { id: q.user.id }, data: { status: "SUSPENDED" } });
    await book(h, q.bearer, bookBody(d2, at(3, "09:00"))).catch(() => undefined);
    await settleAll(h);
    expect(await forUser(q.user.id)).toHaveLength(0);
  });

  it("SMS is sent only for templates with a DLT template id configured, and only to users with a phone", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), q = await makePatient(h);
    await h.prisma.user.update({ where: { id: p.user.id }, data: { phone: `+9198${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}` } });
    await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await settleAll(h);
    expect((await forUser(p.user.id)).map((n) => n.channel)).toEqual(["EMAIL"]); // no template configured: email only

    h.notifier.smsTemplates.add("appointment_confirmed");
    try {
      await h.prisma.user.update({ where: { id: q.user.id }, data: { phone: `+9197${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}` } });
      const qb = await book(h, q.bearer, bookBody(d, at(3, "09:15")));
      await settleAll(h);
      const ch = (await forUser(q.user.id)).map((n) => n.channel).sort();
      expect(ch).toEqual(["EMAIL", "SMS"]);
      const sms = h.notifier.sent.find((m) => m.channel === "SMS" && m.template === "appointment_confirmed")!;
      expect(sms.smsVars).toHaveLength(1);
      expect(sms.smsVars[0]).toMatch(/^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [ap]m$/); // a time, nothing else
      expect(qb.status).toBe(201);
    } finally { h.notifier.smsTemplates.delete("appointment_confirmed"); }
  });
});

describe("privacy of what is sent", () => {
  it("never includes the visit reason, in any channel, row or log of what was sent", async () => {
    const secret = "chest pain and diabetes follow-up";
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    h.notifier.smsTemplates.add("appointment_request_sent");
    try {
      const r = await book(h, p.bearer, { ...bookBody(d, at(3, "09:00")), reason: secret });
      expect(r.status).toBe(201);
      await act(h, d.bearer, r.body.data.id, "approve");
      await act(h, p.bearer, r.body.data.id, "cancel", { reason: secret });
      await settleAll(h, 6);
      const everything = JSON.stringify([h.notifier.sent, await forUser(p.user.id), await forUser(d.user.id), await h.prisma.outboxEvent.findMany({ where: { aggregateId: r.body.data.id } })]);
      expect(everything).not.toMatch(/chest|diabetes/i);
      expect(h.notifier.sent.length).toBeGreaterThan(0);
    } finally { h.notifier.smsTemplates.delete("appointment_request_sent"); }
  });

  it("SMS text carries no doctor, clinic or patient name; every template renders for every mode", () => {
    const base: Vars = { startsAt: "2026-12-03T05:30:00.000Z", timezone: "Asia/Kolkata", doctor: "Dr. Asha Verma", clinic: "Sector 18 Clinic", mode: "IN_PERSON", amountPaise: 123456, fromStartsAt: "2026-12-02T05:30:00.000Z" };
    expect(TEMPLATE_NAMES.length).toBeGreaterThanOrEqual(15);
    for (const t of TEMPLATE_NAMES) for (const mode of ["IN_PERSON", "ONLINE"]) {
      const out = render(t, { ...base, mode });
      expect(out.subject.length).toBeGreaterThan(5);
      expect(out.text).toContain("DoctorConnect");
      expect(out.text).not.toMatch(/undefined|NaN|\[object/);
      for (const v of out.smsVars) expect(v, `${t} SMS var`).not.toMatch(/Asha|Verma|Clinic|Sector/);
      expect(out.text, t).not.toMatch(/reason|diagnos|prescri|symptom/i);
    }
    expect(render("appointment_confirmed", { ...base, mode: "ONLINE" }).text).toContain("online consultation");
    expect(render("payment_received", base).smsVars).toEqual(["Rs 1234.56"]);
  });

  it("times are shown in the clinic's own time zone", () => {
    expect(formatWhen("2026-12-03T05:30:00.000Z", "Asia/Kolkata")).toMatch(/11:00\s?am/i);
    expect(formatWhen("2026-12-03T05:30:00.000Z", "America/New_York")).toMatch(/12:30\s?am/i);
  });
});

describe("reminders", () => {
  it("sends a 24-hour and a 1-hour reminder once each, and not for visits booked too late for them", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(4, "10:00")));
    await settleAll(h);
    const startsAt = new Date(r.body.data.startsAt);
    const base = (await forUser(p.user.id)).length;

    const reminders = async () => (await forUser(p.user.id)).filter((n) => n.template.startsWith("reminder")).map((n) => n.template);
    await notif().enqueueReminders(new Date(startsAt.getTime() - 25 * 3_600_000));
    expect(await reminders()).toEqual([]); // too early
    await notif().enqueueReminders(new Date(startsAt.getTime() - 23 * 3_600_000));
    expect(await reminders()).toEqual(["reminder_24h"]);
    await notif().enqueueReminders(new Date(startsAt.getTime() - 22 * 3_600_000));
    expect(await reminders()).toEqual(["reminder_24h"]); // already sent: not repeated
    await notif().enqueueReminders(new Date(startsAt.getTime() - 30 * 60_000));
    expect(await reminders()).toEqual(["reminder_24h", "reminder_1h"]);
    await notif().deliverDue(new Date(), 2000); // big batch: the shared test database may hold other tests' queued mail
    const mine = await forUser(p.user.id);
    expect(mine.slice(base).map((n) => n.template).sort()).toEqual(["reminder_1h", "reminder_24h"]);
    expect((await mailTo(p.user.id)).filter((m) => m.subject.includes("reminder") || m.subject.includes("soon"))).toHaveLength(2);

    // A visit booked 5 hours ahead never gets a "24 hours" reminder at booking time.
    const q = await makePatient(h);
    const soon = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: q.patient.id, startsAt: new Date(Date.now() + 5 * 3_600_000), status: "CONFIRMED" });
    await notif().enqueueReminders(new Date());
    expect((await forUser(q.user.id)).filter((n) => n.template === "reminder_24h")).toHaveLength(0);
    expect(soon.id).toBeTruthy();
  });

  it("a rescheduled visit is reminded for its NEW time, and pending or cancelled visits are never reminded", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(4, "10:00")));
    const id = r.body.data.id;
    await h.api().post(`/api/v1/appointments/${id}/reschedule`).set("Authorization", p.bearer).set("Idempotency-Key", randomUUID()).send({ startsAt: at(4, "11:00") });
    await notif().enqueueReminders(new Date(at(4, "11:00").getTime() - 23 * 3_600_000));
    const rem = (await forUser(p.user.id)).filter((n) => n.template === "reminder_24h");
    expect(rem).toHaveLength(1);
    expect((rem[0]!.payload as { startsAt: string }).startsAt).toBe(at(4, "11:00").toISOString());

    await act(h, p.bearer, id, "cancel");
    const q = await makePatient(h), d2 = await makeDoctor(h, { bookingMode: "REQUEST" });
    await book(h, q.bearer, bookBody(d2, at(4, "10:00")));
    await notif().enqueueReminders(new Date(at(4, "10:00").getTime() - 23 * 3_600_000));
    expect((await forUser(q.user.id)).filter((n) => n.template.startsWith("reminder"))).toHaveLength(0);
    expect((await forUser(p.user.id)).filter((n) => n.template === "reminder_24h")).toHaveLength(1); // unchanged
  });
});

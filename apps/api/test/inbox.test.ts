import { afterAll, describe, expect, it } from "vitest";
import type { NotificationsService } from "../src/modules/notifications/notifications.service.js";
import { makeHarness } from "./helpers.js";
import { at, book, bookBody, makeDoctor, makePatient } from "./engine-fixtures.js";
import { settleAll } from "./payments-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const notif = () => h.app.locals.notifications as NotificationsService;
const get = (path: string, bearer?: string) => { const r = h.api().get(`/api/v1${path}`); return bearer ? r.set("Authorization", bearer) : r; };
const post = (path: string, bearer: string, body: object = {}) => h.api().post(`/api/v1${path}`).set("Authorization", bearer).send(body);
const put = (path: string, bearer: string, body: object) => h.api().put(`/api/v1${path}`).set("Authorization", bearer).send(body);
const rows = async (userId: string) => (await h.prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }));

async function bookedPatient(over: object = {}) {
  const d = await makeDoctor(h), p = await makePatient(h);
  const r = await book(h, p.bearer, { ...bookBody(d, at(3, "09:00")), ...over });
  await settleAll(h);
  return { d, p, appointmentId: r.body.data.id as string };
}

describe("the in-app inbox", () => {
  it("receives what was emailed, newest first, with a link to the appointment, and counts unread", async () => {
    const { p, d, appointmentId } = await bookedPatient();
    const list = await get("/notifications", p.bearer);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ template: "appointment_confirmed", title: "Your appointment is confirmed", appointmentId, readAt: null });
    expect(list.body.data[0].body).toContain(d.doctor.displayName);
    expect(list.body.data[0].body).not.toContain("automated message"); // the email footer is not repeated in the app
    expect(list.body.meta).toMatchObject({ unread: 1, page: { total: 1, totalPages: 1 } });
    expect((await get("/notifications/unread-count", p.bearer)).body.data).toEqual({ count: 1 });
    expect((await get("/notifications", d.bearer)).body.data[0].template).toBe("appointment_new"); // the doctor has their own
  });

  it("marks one or all read, keeps the first read time, and cannot touch anyone else's", async () => {
    const { p, d } = await bookedPatient();
    const id = (await get("/notifications", p.bearer)).body.data[0].id;
    expect((await post(`/notifications/${id}/read`, d.bearer)).status).toBe(404); // the doctor cannot read the patient's message
    expect((await get("/notifications", d.bearer)).body.meta.unread).toBe(1);

    expect((await post(`/notifications/${id}/read`, p.bearer)).status).toBe(200);
    const first = (await h.prisma.notification.findUniqueOrThrow({ where: { id } })).readAt!;
    await post(`/notifications/${id}/read`, p.bearer);
    expect((await h.prisma.notification.findUniqueOrThrow({ where: { id } })).readAt).toEqual(first);
    expect((await get("/notifications/unread-count", p.bearer)).body.data.count).toBe(0);
    expect((await get("/notifications?unread=true", p.bearer)).body.data).toHaveLength(0);

    expect((await post("/notifications/read-all", d.bearer)).body.data.marked).toBe(1);
    expect((await get("/notifications/unread-count", d.bearer)).body.data.count).toBe(0);
    expect((await post("/notifications/not-a-uuid/read", p.bearer)).status).toBe(404);
  });

  it("needs a signed-in user, and email and SMS rows are never shown in the inbox or marked read", async () => {
    expect((await get("/notifications")).status).toBe(401);
    const { p } = await bookedPatient();
    const emailRow = (await rows(p.user.id)).find((n) => n.channel === "EMAIL")!;
    expect((await post(`/notifications/${emailRow.id}/read`, p.bearer)).status).toBe(404);
    expect((await get("/notifications", p.bearer)).body.data.map((n: { id: string }) => n.id)).not.toContain(emailRow.id);
  });

  it("stores ids and times only: never the visit reason", async () => {
    const secret = "chest pain and diabetes follow-up";
    const { p } = await bookedPatient({ reason: secret });
    expect(JSON.stringify(await rows(p.user.id))).not.toMatch(/chest|diabetes/i);
    expect(JSON.stringify((await get("/notifications", p.bearer)).body)).not.toMatch(/chest|diabetes/i);
  });

  it("pages", async () => {
    const { p } = await bookedPatient();
    for (let i = 0; i < 3; i++) await notif().notifyUser(p.user.id, "complaint_updated", `test:${p.user.id}:${i}`, { ticket: `DC-${i}` });
    const page1 = await get("/notifications?pageSize=2&page=1", p.bearer);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.page).toMatchObject({ total: 4, totalPages: 2 });
    expect((await get("/notifications?pageSize=2&page=2", p.bearer)).body.data).toHaveLength(2);
    expect((await get("/notifications?pageSize=500", p.bearer)).status).toBe(400);
  });
});

describe("notification preferences", () => {
  it("default to everything on, and can be changed (strictly validated)", async () => {
    const p = await makePatient(h);
    expect((await get("/notifications/preferences", p.bearer)).body.data).toEqual({ emailEnabled: true, smsEnabled: true, remindersEnabled: true });
    expect((await put("/notifications/preferences", p.bearer, { emailEnabled: false, smsEnabled: true, remindersEnabled: false })).body.data).toEqual({ emailEnabled: false, smsEnabled: true, remindersEnabled: false });
    expect((await get("/notifications/preferences", p.bearer)).body.data.emailEnabled).toBe(false);
    for (const bad of [{}, { emailEnabled: "no", smsEnabled: true, remindersEnabled: true }, { emailEnabled: true, smsEnabled: true, remindersEnabled: true, other: 1 }]) {
      expect((await put("/notifications/preferences", p.bearer, bad)).status).toBe(400);
    }
    expect((await get("/notifications/preferences")).status).toBe(401);
  });

  it("with email off: no email is queued or sent, but the inbox still gets the message", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await put("/notifications/preferences", p.bearer, { emailEnabled: false, smsEnabled: true, remindersEnabled: true });
    await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    await settleAll(h);
    expect((await rows(p.user.id)).map((n) => n.channel)).toEqual(["IN_APP"]);
    expect(h.notifier.to(p.user.email!)).toHaveLength(0);
    expect((await get("/notifications", p.bearer)).body.data).toHaveLength(1);
  });

  it("with SMS off: no SMS even for a template that has one", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await h.prisma.user.update({ where: { id: p.user.id }, data: { phone: `+9196${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}` } });
    await put("/notifications/preferences", p.bearer, { emailEnabled: true, smsEnabled: false, remindersEnabled: true });
    h.notifier.smsTemplates.add("appointment_confirmed");
    try {
      await book(h, p.bearer, bookBody(d, at(3, "09:00")));
      await settleAll(h);
      expect((await rows(p.user.id)).map((n) => n.channel).sort()).toEqual(["EMAIL", "IN_APP"]);
    } finally { h.notifier.smsTemplates.delete("appointment_confirmed"); }
  });

  it("with reminders off: no reminder in any channel, while booking messages still arrive", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), q = await makePatient(h);
    await put("/notifications/preferences", p.bearer, { emailEnabled: true, smsEnabled: true, remindersEnabled: false });
    const a = await book(h, p.bearer, bookBody(d, at(4, "10:00")));
    await book(h, q.bearer, bookBody(d, at(4, "10:15")));
    await settleAll(h);
    await notif().enqueueReminders(new Date(new Date(a.body.data.startsAt).getTime() - 23 * 3_600_000));
    expect((await rows(p.user.id)).filter((n) => n.template.startsWith("reminder"))).toHaveLength(0);
    expect((await rows(p.user.id)).some((n) => n.template === "appointment_confirmed")).toBe(true);
    expect((await rows(q.user.id)).filter((n) => n.template === "reminder_24h").map((n) => n.channel).sort()).toEqual(["EMAIL", "IN_APP"]); // others unaffected
  });

  it("a suspended person gets nothing new, in the inbox or elsewhere", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await h.prisma.user.update({ where: { id: p.user.id }, data: { status: "SUSPENDED" } });
    await notif().notifyUser(p.user.id, "complaint_updated", `test:${p.user.id}`, { ticket: "DC-1" });
    expect(await rows(p.user.id)).toHaveLength(0);
    expect(d.user.id).toBeTruthy();
  });

  it("handling the same event twice does not duplicate the inbox message", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    const ev = await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: r.body.data.id, type: "appointment.confirmed" } });
    const msg = { id: ev.id, type: ev.type, aggregateId: ev.aggregateId, payload: ev.payload, attempts: 0, createdAt: ev.createdAt };
    await Promise.all([notif().handleEvent(msg), notif().handleEvent(msg), notif().handleEvent(msg)]);
    expect((await rows(p.user.id)).filter((n) => n.channel === "IN_APP")).toHaveLength(1);
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { at, makeDoctor, makePatient } from "./engine-fixtures.js";
import { onlineBooking, startOrder, verify } from "./payments-fixtures.js";
import { MockVideo } from "../src/adapters/video.js";

let now = new Date();
const video = new MockVideo();
const h = makeHarness({}, { video, clock: () => now });
afterAll(() => h.close());

const call = (bearer: string, method: "get" | "post", id: string, path = "") => h.api()[method](`/api/v1/appointments/${id}/video${path}`).set("Authorization", bearer);

describe("an online visit from search to the end of the call, with nothing inserted by hand", () => {
  it("books and pays through the real routes, waits, joins on time, completes, and the payment stays intact", async () => {
    const d = await makeDoctor(h, { onlineFee: 40000 });
    const p = await makePatient(h);

    // Book an ONLINE slot and pay for it, as the apps do.
    const appt = await onlineBooking(h, d, p, 3, "14:00", { mode: "ONLINE" });
    expect(appt).toMatchObject({ status: "PENDING_PAYMENT", feePaise: 40000 });
    const order = await startOrder(h, p, appt.id);
    const gp = h.gateway.pay(order.body.data.orderId);
    expect((await verify(h, p, order.body.data.orderId, gp.id)).status).toBe(200);
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("CONFIRMED");

    // Three days early: the room is closed, and nothing has been created for it.
    expect((await call(p.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_NOT_OPEN");
    expect(video.rooms.size).toBe(0);

    // Five minutes before the start the patient arrives first and waits.
    const startsAt = at(3, "14:00");
    now = new Date(startsAt.getTime() - 5 * 60_000);
    expect((await call(p.bearer, "post", appt.id, "/join")).body.data).toMatchObject({ state: "WAITING_ROOM", patientWaiting: true });
    expect(video.tokens).toHaveLength(0);

    // The doctor enters, then the patient is let in.
    const doc = await call(d.bearer, "post", appt.id, "/join");
    expect(doc.body.data.joinUrl).toContain("?t=");
    expect((await call(p.bearer, "get", appt.id)).body.data.state).toBe("READY");
    const pat = await call(p.bearer, "post", appt.id, "/join");
    expect(pat.body.data.joinUrl).toContain("?t=");
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("IN_PROGRESS");

    // The doctor ends the visit during the slot.
    now = new Date(startsAt.getTime() + 20 * 60_000);
    const end = await call(d.bearer, "post", appt.id, "/end");
    expect(end.body.data.state).toBe("ENDED");
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } })).status).toBe("COMPLETED");
    expect([...video.rooms.values()].every((r) => r.closed)).toBe(true);

    // The money was never touched by any of this.
    const pay = await h.prisma.payment.findFirstOrThrow({ where: { appointmentId: appt.id } });
    expect(pay).toMatchObject({ status: "CAPTURED", amountPaise: 40000 });
    expect(await h.prisma.refund.count({ where: { paymentId: pay.id } })).toBe(0);

    // Nobody can come back in afterwards.
    expect((await call(p.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_ENDED");
  });

  it("a visit cancelled by the doctor cannot be joined, and the room is never opened", async () => {
    const d = await makeDoctor(h);
    const p = await makePatient(h);
    const appt = await onlineBooking(h, d, p, 4, "14:00", { mode: "ONLINE" });
    const order = await startOrder(h, p, appt.id);
    await verify(h, p, order.body.data.orderId, h.gateway.pay(order.body.data.orderId).id);
    expect((await h.api().post(`/api/v1/appointments/${appt.id}/cancel`).set("Authorization", d.bearer).send({ reason: "Emergency" })).status).toBe(200);
    now = new Date(at(4, "14:00").getTime() - 2 * 60_000);
    const before = video.rooms.size;
    expect((await call(p.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_UNAVAILABLE");
    expect((await call(d.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_UNAVAILABLE");
    expect(video.rooms.size).toBe(before);
  });
});

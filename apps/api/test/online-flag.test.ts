import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/platform/config.js";
import { makeHarness, testEnv } from "./helpers.js";
import { at, book, bookBody, istDate, makeDoctor, makePatient } from "./engine-fixtures.js";

const off = makeHarness({ ONLINE_CONSULTS_ENABLED: "false" });
const on = makeHarness({ ONLINE_CONSULTS_ENABLED: "true" });
afterAll(async () => { await off.close(); await on.close(); });

describe("online consultations switch (off until the video session exists)", () => {
  it("is off by default, so a fresh deployment cannot sell a service it cannot deliver", () => {
    const env = testEnv() as Record<string, string>;
    delete env.ONLINE_CONSULTS_ENABLED;
    expect(loadConfig(env as never).ONLINE_CONSULTS_ENABLED).toBe(false);
  });

  it("refuses to book an online consultation, with a clear reason, while in-person booking still works", async () => {
    const d = await makeDoctor(off), p = await makePatient(off);
    const online = await book(off, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }));
    expect(online.status).toBe(409);
    expect(online.body.error).toMatchObject({ code: "MODE_NOT_OFFERED", message: "Online consultations are not available yet." });
    expect(await off.prisma.appointment.count({ where: { doctorId: d.doctor.id } })).toBe(0); // nothing was held or charged
    expect((await book(off, p.bearer, bookBody(d, at(3, "09:00")))).status).toBe(201);
  });

  it("offers no online slots, even for a doctor who has online hours set", async () => {
    const d = await makeDoctor(off);
    const day = istDate(3);
    const slots = (await off.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${day}&days=1`)).body.data as { mode: string }[];
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.every((s) => s.mode === "IN_PERSON")).toBe(true);
    const asked = (await off.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${day}&days=1&mode=ONLINE`)).body.data;
    expect(asked).toEqual([]);
  });

  it("does not advertise online visits in search results or the public profile", async () => {
    const d = await makeDoctor(off, { offersOnline: true, onlineFee: 30000 });
    const profile = (await off.api().get(`/api/v1/doctors/${d.doctor.id}`)).body.data;
    expect(profile).toMatchObject({ offersOnline: false, onlineFeePaise: null });
    const hit = (await off.api().get(`/api/v1/doctors?q=${encodeURIComponent(d.doctor.displayName)}`)).body.data[0];
    expect(hit.offersOnline).toBe(false);
    expect((await off.api().get("/api/v1/doctors?mode=ONLINE&city=Noida")).body.meta.page.total).toBe(0);
  });

  it("a doctor whose only open hours are online does not show as free on a day, because nobody could book them", async () => {
    const d = await makeDoctor(off, { noRules: true });
    await off.prisma.availabilityRule.createMany({ data: Array.from({ length: 7 }, (_v, weekday) => ({ doctorId: d.doctor.id, clinicId: d.clinic.id, weekday, startMinute: 840, endMinute: 960, slotMinutes: 30, mode: "ONLINE" as const })) });
    const res = (await off.api().get(`/api/v1/doctors?q=${encodeURIComponent(d.doctor.displayName)}&date=${istDate(3)}`)).body.data;
    for (const h of res) expect(h.hasOpenSlotOnRequestedDate).not.toBe(true);
  });

  it("when the switch is on, everything behaves as before", async () => {
    const d = await makeDoctor(on), p = await makePatient(on);
    expect((await on.api().get(`/api/v1/doctors/${d.doctor.id}`)).body.data).toMatchObject({ offersOnline: true, onlineFeePaise: 30000 });
    const slots = (await on.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${istDate(3)}&days=1`)).body.data as { mode: string }[];
    expect(slots.some((s) => s.mode === "ONLINE")).toBe(true);
    expect((await book(on, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).status).toBe(201);
  });
});

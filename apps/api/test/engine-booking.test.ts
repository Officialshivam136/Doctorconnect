import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, seedUser } from "./helpers.js";
import { at, assertInvariants, book, bookBody, istDate, makeDoctor, makePatient, makeVerifiedOrg, mint } from "./engine-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());

const eventTypes = async (aggregateId: string) => (await h.prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);

describe("the three booking models", () => {
  it("instant + pay at clinic → CONFIRMED immediately, slot confirmed, events and audit written", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:15")));
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: "CONFIRMED", feePaise: 50000, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", viewerRole: "PATIENT" });
    expect(r.body.data.actions).toMatchObject({ cancel: true, approve: false });
    const a = await h.prisma.appointment.findUniqueOrThrow({ where: { id: r.body.data.id }, include: { reservation: true } });
    expect(a.reservation).toMatchObject({ status: "CONFIRMED", holdExpiresAt: null });
    expect(await eventTypes(a.id)).toEqual(["appointment.created", "appointment.confirmed"]);
    expect(await h.prisma.auditLog.count({ where: { action: "appointment.created", entityId: a.id, actorId: p.user.id } })).toBe(1);
    await assertInvariants(h, d.doctor.id);
  });

  it("instant + online payment → PENDING_PAYMENT with a 10-minute hold, priced at the ONLINE fee", async () => {
    const d = await makeDoctor(h, { fee: 90000, onlineFee: 30000 }), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }));
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe("PENDING_PAYMENT");
    expect(r.body.data.feePaise).toBe(30000);
    const hold = new Date(r.body.data.holdExpiresAt).getTime() - Date.now();
    expect(hold).toBeGreaterThan(9 * 60_000);
    expect(hold).toBeLessThanOrEqual(10 * 60_000 + 2000);
    const res = await h.prisma.slotReservation.findFirstOrThrow({ where: { appointment: { id: r.body.data.id } } });
    expect(res.status).toBe("HELD");
    expect(await eventTypes(r.body.data.id)).toEqual(["appointment.created"]); // not confirmed until payment
  });

  it("request mode → PENDING_APPROVAL, the slot is held for the approval window", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    expect(r.body.data.status).toBe("PENDING_APPROVAL");
    const window = new Date(r.body.data.holdExpiresAt).getTime() - Date.now();
    expect(window).toBeGreaterThan(23 * 3_600_000);
    expect(window).toBeLessThanOrEqual(24 * 3_600_000 + 2000);
    expect(await eventTypes(r.body.data.id)).toEqual(["appointment.created", "appointment.pending_approval"]);
    // The held slot is not offered to anyone else.
    const other = await makePatient(h);
    expect((await book(h, other.bearer, bookBody(d, at(3, "09:00")))).body.error.code).toBe("SLOT_UNAVAILABLE");
  });

  it("a free online consultation needs no payment step", async () => {
    const d = await makeDoctor(h, { onlineFee: 0 }), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, at(3, "14:30"), { mode: "ONLINE", paymentMode: "ONLINE" }));
    expect(r.body.data.status).toBe("CONFIRMED");
  });

  it("the server decides the price; a client-supplied fee is ignored", async () => {
    const d = await makeDoctor(h, { fee: 70000 }), p = await makePatient(h);
    const r = await book(h, p.bearer, { ...bookBody(d, at(3, "09:00")), feePaise: 1, status: "COMPLETED" });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ feePaise: 70000, status: "CONFIRMED" });
  });
});

describe("server-side validation: the client is never trusted", () => {
  const cases: [string, () => Date, string][] = [
    ["off the slot boundary", () => at(3, "09:07"), "SLOT_NOT_OFFERED"],
    ["before the working window", () => at(3, "08:45"), "SLOT_NOT_OFFERED"],
    ["a slot that would overrun the window", () => at(3, "12:50"), "SLOT_NOT_OFFERED"],
    ["inside the lunch gap", () => at(3, "13:30"), "SLOT_NOT_OFFERED"],
    ["in the past", () => new Date(Date.now() - 3_600_000), "SLOT_NOT_OFFERED"],
    ["with stray milliseconds", () => new Date(at(3, "09:00").getTime() + 7), "SLOT_NOT_OFFERED"],
  ];
  it.each(cases)("rejects a time %s", async (_n, when, code) => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const r = await book(h, p.bearer, bookBody(d, when()));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe(code);
    expect(await h.prisma.appointment.count({ where: { doctorId: d.doctor.id } })).toBe(0);
    expect(await h.prisma.slotReservation.count({ where: { doctorId: d.doctor.id } })).toBe(0);
  });

  it("enforces the consultation mode of the schedule window", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    expect((await book(h, p.bearer, bookBody(d, at(3, "09:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.error.code).toBe("SLOT_NOT_OFFERED");
    expect((await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "IN_PERSON" }))).body.error.code).toBe("SLOT_NOT_OFFERED");
  });

  it("honours the configured lead time (fixed clock) and booking horizon", async () => {
    // "Now" is 08:50 IST on day +3: the 09:00 and 09:15 slots are inside the default 30-minute lead, 09:30 is not.
    const lead = makeHarness({}, { clock: () => at(3, "08:50") });
    const d = await makeDoctor(lead), p = await makePatient(lead);
    expect((await book(lead, p.bearer, bookBody(d, at(3, "09:00")))).body.error.code).toBe("SLOT_NOT_OFFERED"); // 10 min away
    expect((await book(lead, p.bearer, bookBody(d, at(3, "09:15")))).body.error.code).toBe("SLOT_NOT_OFFERED"); // 25 min away
    expect((await book(lead, p.bearer, bookBody(d, at(3, "09:30")))).status).toBe(201); // 40 min away
    await lead.close();

    const strict = makeHarness({ BOOKING_HORIZON_DAYS: "5" });
    const d2 = await makeDoctor(strict), p2 = await makePatient(strict);
    expect((await book(strict, p2.bearer, bookBody(d2, at(9, "09:00")))).body.error.code).toBe("SLOT_NOT_OFFERED"); // beyond 5 days
    expect((await book(strict, p2.bearer, bookBody(d2, at(4, "09:00")))).status).toBe(201);
    await strict.close();
  });

  it("refuses doctors and locations that are not publicly bookable (404, indistinguishable)", async () => {
    const p = await makePatient(h);
    const ok = await makeDoctor(h);
    const suspended = await makeDoctor(h, { status: "SUSPENDED" });
    const unverifiedOrg = await makeDoctor(h, { orgId: (await makeVerifiedOrg(h, "SUBMITTED")).org.id });
    const unlinked = await makeDoctor(h);
    for (const body of [
      { ...bookBody(ok, at(3, "09:00")), doctorId: randomUUID() },
      bookBody(suspended, at(3, "09:00")),
      bookBody(unverifiedOrg, at(3, "09:00")),
      { ...bookBody(ok, at(3, "09:00")), clinicId: unlinked.clinic.id }, // a real clinic, but not this doctor's
    ]) {
      const r = await book(h, p.bearer, body);
      expect(r.status).toBe(404);
    }
    expect(await h.prisma.appointment.count({ where: { patientId: p.patient.id } })).toBe(0);
  });

  it("enforces what the doctor offers: online consultations, payment modes", async () => {
    const p = await makePatient(h);
    const noOnline = await makeDoctor(h, { offersOnline: false });
    expect((await book(h, p.bearer, bookBody(noOnline, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.error.code).toBe("MODE_NOT_OFFERED");
    const d = await makeDoctor(h);
    const prepayOnly = await book(h, p.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "PAY_AT_CLINIC" }));
    expect(prepayOnly.status).toBe(400);
    const noClinicPay = await makeDoctor(h, { payAtClinic: false });
    expect((await book(h, p.bearer, bookBody(noClinicPay, at(3, "09:00")))).body.error.code).toBe("PAY_AT_CLINIC_UNAVAILABLE");
  });

  it("books for a dependent the patient owns, and only those", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), stranger = await makePatient(h);
    const child = await h.prisma.patientDependent.create({ data: { patientId: p.patient.id, fullName: "Child Fictional", relationship: "child" } });
    const foreign = await h.prisma.patientDependent.create({ data: { patientId: stranger.patient.id, fullName: "Not Yours", relationship: "child" } });
    expect((await book(h, p.bearer, bookBody(d, at(3, "09:00"), { dependentId: foreign.id }))).status).toBe(404);
    const ok = await book(h, p.bearer, bookBody(d, at(3, "09:15"), { dependentId: child.id, reason: "Fever for two days" }));
    expect(ok.status).toBe(201);
    const seen = await h.api().get(`/api/v1/appointments/${ok.body.data.id}`).set("Authorization", d.bearer);
    expect(seen.body.data.patient).toMatchObject({ name: "Child Fictional", relationship: "child" });
  });

  it("requires a patient session and an Idempotency-Key", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const body = bookBody(d, at(3, "09:00"));
    expect((await h.api().post("/api/v1/appointments").send(body)).status).toBe(401);
    expect((await h.api().post("/api/v1/appointments").set("Authorization", p.bearer).send(body)).status).toBe(400);
    expect((await h.api().post("/api/v1/appointments").set("Authorization", p.bearer).set("Idempotency-Key", "short").send(body)).status).toBe(400);
    expect((await book(h, d.bearer, body)).status).toBe(403); // doctors do not book
    const { user } = await seedUser(h.prisma, "SUPPORT_AGENT");
    expect((await book(h, await mint(h, user.id, "SUPPORT_AGENT"), body)).status).toBe(403);
    const bad = await book(h, p.bearer, { ...body, mode: "TELEPATHY" });
    expect(bad.status).toBe(400);
  });
});

describe("no double booking", () => {
  it("a taken slot is refused; the adjacent slot is fine", async () => {
    const d = await makeDoctor(h), a = await makePatient(h), b = await makePatient(h);
    expect((await book(h, a.bearer, bookBody(d, at(3, "10:00")))).status).toBe(201);
    const clash = await book(h, b.bearer, bookBody(d, at(3, "10:00")));
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("SLOT_UNAVAILABLE");
    expect((await book(h, b.bearer, bookBody(d, at(3, "10:15")))).status).toBe(201);
    await assertInvariants(h, d.doctor.id);
  });

  it("one person cannot hold two overlapping appointments, even with different doctors; cancelling frees them", async () => {
    const d1 = await makeDoctor(h), d2 = await makeDoctor(h), p = await makePatient(h);
    const first = await book(h, p.bearer, bookBody(d1, at(3, "09:00")));
    const second = await book(h, p.bearer, bookBody(d2, at(3, "09:00")));
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("ALREADY_BOOKED_AT_THAT_TIME");
    // The failed attempt left nothing behind: no reservation, appointment, event or idempotency row.
    expect(await h.prisma.slotReservation.count({ where: { doctorId: d2.doctor.id } })).toBe(0);
    expect(await h.prisma.outboxEvent.count({ where: { payload: { path: ["doctorId"], equals: d2.doctor.id } } })).toBe(0);
    await h.api().post(`/api/v1/appointments/${first.body.data.id}/cancel`).set("Authorization", p.bearer).send({});
    expect((await book(h, p.bearer, bookBody(d2, at(3, "09:00")))).status).toBe(201);
  });

  it("a dependent and their parent may be seen at the same time", async () => {
    const d1 = await makeDoctor(h), d2 = await makeDoctor(h), p = await makePatient(h);
    const kid = await h.prisma.patientDependent.create({ data: { patientId: p.patient.id, fullName: "Kid Fictional", relationship: "child" } });
    expect((await book(h, p.bearer, bookBody(d1, at(3, "09:00")))).status).toBe(201);
    expect((await book(h, p.bearer, bookBody(d2, at(3, "09:00"), { dependentId: kid.id }))).status).toBe(201);
  });

  it("anti-hoarding: a patient may hold only a few unpaid slots at once", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const slots = ["14:00", "14:30", "15:00", "15:30"];
    const rs = [];
    for (const s of slots) rs.push(await book(h, p.bearer, bookBody(d, at(3, s), { mode: "ONLINE", paymentMode: "ONLINE" })));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 429]);
    expect(rs[3]!.body.error.code).toBe("TOO_MANY_HOLDS");
    expect((await book(h, other.bearer, bookBody(d, at(3, "15:30"), { mode: "ONLINE", paymentMode: "ONLINE" }))).status).toBe(201); // other patients unaffected
  });
});

describe("idempotency", () => {
  it("replaying a key returns the original booking without creating another", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const key = randomUUID();
    const body = bookBody(d, at(3, "09:00"));
    const first = await book(h, p.bearer, body, key);
    const again = await book(h, p.bearer, body, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(await h.prisma.appointment.count({ where: { doctorId: d.doctor.id } })).toBe(1);
  });

  it("the same key with a different request is refused", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const key = randomUUID();
    await book(h, p.bearer, bookBody(d, at(3, "09:00")), key);
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:15")), key);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("keys are scoped per user", async () => {
    const d = await makeDoctor(h), a = await makePatient(h), b = await makePatient(h);
    const key = randomUUID();
    expect((await book(h, a.bearer, bookBody(d, at(3, "09:00")), key)).status).toBe(201);
    expect((await book(h, b.bearer, bookBody(d, at(3, "09:15")), key)).status).toBe(201);
  });

  it("a failed attempt does not burn the key: the retry runs again", async () => {
    const d = await makeDoctor(h), a = await makePatient(h), b = await makePatient(h);
    const taken = await book(h, a.bearer, bookBody(d, at(3, "09:00")));
    const key = randomUUID();
    expect((await book(h, b.bearer, bookBody(d, at(3, "09:00")), key)).status).toBe(409);
    await h.api().post(`/api/v1/appointments/${taken.body.data.id}/cancel`).set("Authorization", a.bearer).send({});
    expect((await book(h, b.bearer, bookBody(d, at(3, "09:00")), key)).status).toBe(201);
  });
});

describe("open slots", () => {
  const slots = (id: string, qs: string) => h.api().get(`/api/v1/availability/doctors/${id}/slots?${qs}`);

  it("lists real open slots and removes booked, held and blocked ones; expired holds reappear", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), p2 = await makePatient(h);
    const date = istDate(3);
    const all = await slots(d.doctor.id, `date=${date}&mode=IN_PERSON`);
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(16); // 09:00-13:00 in 15-minute slots
    expect(all.body.data[0].startsAt).toBe(at(3, "09:00").toISOString());

    await book(h, p.bearer, bookBody(d, at(3, "09:00"))); // confirmed
    const held = await book(h, p2.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" })); // held
    await h.prisma.availabilityException.create({ data: { doctorId: d.doctor.id, startsAt: at(3, "10:00"), endsAt: at(3, "10:30") } });

    const inPerson = (await slots(d.doctor.id, `date=${date}&mode=IN_PERSON`)).body.data.map((s: any) => s.startsAt);
    expect(inPerson).not.toContain(at(3, "09:00").toISOString());
    expect(inPerson).not.toContain(at(3, "10:00").toISOString());
    expect(inPerson).not.toContain(at(3, "10:15").toISOString());
    expect(inPerson).toContain(at(3, "10:30").toISOString());
    expect(inPerson).toHaveLength(13);

    const online = () => slots(d.doctor.id, `date=${date}&mode=ONLINE`).then((r) => r.body.data.map((s: any) => s.startsAt));
    expect(await online()).not.toContain(at(3, "14:00").toISOString());
    await h.prisma.slotReservation.updateMany({ where: { appointment: { id: held.body.data.id } }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    expect(await online()).toContain(at(3, "14:00").toISOString()); // a lapsed hold is reported as free even before the sweep runs
  });

  it("supports multi-day ranges and clinic filters, and rejects bad input", async () => {
    const d = await makeDoctor(h);
    const r = await slots(d.doctor.id, `date=${istDate(3)}&days=2&mode=ONLINE`);
    expect(r.body.data).toHaveLength(2 * 4);
    expect(new Set(r.body.data.map((s: any) => s.localDate))).toEqual(new Set([istDate(3), istDate(4)]));
    expect((await slots(d.doctor.id, `date=${istDate(3)}&clinicId=${randomUUID()}`)).status).toBe(404);
    for (const qs of ["", "date=nope", "date=2030-02-31", `date=${istDate(3)}&days=99`, `date=${istDate(3)}&mode=X`]) expect((await slots(d.doctor.id, qs)).status).toBe(400);
  });

  it("offers nothing for doctors who are not publicly bookable, or malformed ids", async () => {
    const s = await makeDoctor(h, { status: "SUSPENDED" });
    expect((await slots(s.doctor.id, `date=${istDate(3)}`)).status).toBe(404);
    expect((await slots("not-a-uuid", `date=${istDate(3)}`)).status).toBe(404);
  });

  it("respects clinic timezones, not the server's", async () => {
    const d = await makeDoctor(h, { timezone: "America/New_York" });
    const r = await slots(d.doctor.id, `date=${istDate(4)}&mode=IN_PERSON`);
    expect(r.body.data.length).toBeGreaterThan(0);
    const first = new Date(r.body.data[0].startsAt);
    // 09:00 in New York is 13:00 or 14:00 UTC depending on DST, never 03:30 UTC (09:00 IST).
    expect([13, 14]).toContain(first.getUTCHours());
  });
});

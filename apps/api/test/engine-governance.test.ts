import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness, seedUser } from "./helpers.js";
import { act, assertInvariants, at, book, bookBody, insertAppt, istDate, makeDoctor, makePatient, makeStaff, makeVerifiedOrg, mint, type H } from "./engine-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());

const inMin = (m: number) => new Date(Date.now() + m * 60_000);
const auth = (b: string) => ({ Authorization: b });
const api = (bearer: string, method: "get" | "post" | "patch" | "delete", path: string, body?: object) => {
  const r = h.api()[method](`/api/v1${path}`).set("Authorization", bearer);
  return body ? r.send(body) : r;
};
const status = async (id: string) => (await h.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;

async function admin() {
  const { user } = await seedUser(h.prisma, "PLATFORM_ADMIN");
  return mint(h, user.id, "PLATFORM_ADMIN");
}
const rule = (clinicId: string, over: object = {}) => ({ clinicId, weekday: 1, startTime: "09:00", endTime: "12:00", slotMinutes: 15, mode: "IN_PERSON", ...over });

describe("schedule rules", () => {
  it("a doctor builds a weekly schedule; overlaps and nonsense are refused", async () => {
    const d = await makeDoctor(h, { noRules: true });
    const base = `/availability/doctors/${d.doctor.id}/rules`;
    expect((await api(d.bearer, "post", base, rule(d.clinic.id))).status).toBe(201);
    expect((await api(d.bearer, "post", base, rule(d.clinic.id, { startTime: "11:00", endTime: "13:00" }))).body.error.code).toBe("SCHEDULE_OVERLAP");
    expect((await api(d.bearer, "post", base, rule(d.clinic.id, { mode: "ONLINE", startTime: "10:00", endTime: "11:00" }))).body.error.code).toBe("SCHEDULE_OVERLAP"); // one place, one mode at a time
    expect((await api(d.bearer, "post", base, rule(d.clinic.id, { startTime: "12:00", endTime: "14:00" }))).status).toBe(201); // adjacent is fine
    expect((await api(d.bearer, "post", base, rule(d.clinic.id, { weekday: 2 }))).status).toBe(201);
    expect((await api(d.bearer, "get", base)).body.data).toHaveLength(3);

    for (const bad of [{ endTime: "08:00" }, { slotMinutes: 3 }, { slotMinutes: 200 }, { startTime: "9am" }, { weekday: 7 }, { endTime: "09:10" }, { clinicId: "nope" }]) {
      expect((await api(d.bearer, "post", base, rule(d.clinic.id, { weekday: 3, ...bad }))).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await api(d.bearer, "post", base, rule(randomUUID()))).status).toBe(404); // not one of the doctor's locations
  });

  it("editing or deleting a window never cancels what patients already hold; it only stops new offers", async () => {
    const d = await makeDoctor(h, { noRules: true }), p = await makePatient(h);
    const weekday = new Date(`${istDate(3)}T00:00:00Z`).getUTCDay();
    const base = `/availability/doctors/${d.doctor.id}/rules`;
    const created = await api(d.bearer, "post", base, rule(d.clinic.id, { weekday, startTime: "09:00", endTime: "13:00" }));
    const booked = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const slots = () => h.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${istDate(3)}&mode=IN_PERSON`).then((r) => r.body.data);
    expect((await slots()).length).toBe(15);

    expect((await api(d.bearer, "patch", `${base}/${created.body.data.id}`, { endTime: "10:00" })).status).toBe(200);
    expect(await slots()).toHaveLength(3); // 09:15..09:45 remain; 09:00 is taken
    expect((await api(d.bearer, "delete", `${base}/${created.body.data.id}`)).status).toBe(200);
    expect(await slots()).toEqual([]);
    expect(await status(booked)).toBe("CONFIRMED"); // untouched
    expect((await book(h, (await makePatient(h)).bearer, bookBody(d, at(3, "09:30")))).body.error.code).toBe("SLOT_NOT_OFFERED");
    expect((await api(p.bearer, "get", `/appointments/${booked}`)).body.data.status).toBe("CONFIRMED");
  });

  it("deactivating and re-activating respects overlaps", async () => {
    const d = await makeDoctor(h, { noRules: true });
    const base = `/availability/doctors/${d.doctor.id}/rules`;
    const a = (await api(d.bearer, "post", base, rule(d.clinic.id))).body.data.id;
    expect((await api(d.bearer, "patch", `${base}/${a}`, { active: false })).body.data.active).toBe(false);
    expect((await api(d.bearer, "post", base, rule(d.clinic.id, { startTime: "10:00", endTime: "11:00" }))).status).toBe(201);
    expect((await api(d.bearer, "patch", `${base}/${a}`, { active: true })).body.error.code).toBe("SCHEDULE_OVERLAP");
    expect((await api(d.bearer, "patch", `${base}/${a}`, {})).status).toBe(400);
  });

  it("only the doctor, or their organization's owner/admin for that organization's branches, may manage rules", async () => {
    const { org, ownerBearer } = await makeVerifiedOrg(h);
    const inOrg = await makeDoctor(h, { orgId: org.id, noRules: true });
    const indie = await makeDoctor(h, { noRules: true });
    const desk = await makeStaff(h, org.id, "RECEPTIONIST");
    const stranger = await makeVerifiedOrg(h);
    const p = await makePatient(h), otherDoctor = await makeDoctor(h);
    const base = `/availability/doctors/${inOrg.doctor.id}/rules`;

    for (const who of [desk.bearer, stranger.ownerBearer, p.bearer, otherDoctor.bearer]) {
      expect((await api(who, "get", base)).status).toBe(404);
      expect((await api(who, "post", base, rule(inOrg.clinic.id))).status).toBe(404);
    }
    expect((await api(ownerBearer, "post", base, rule(inOrg.clinic.id))).status).toBe(201); // their own branch
    expect((await api(ownerBearer, "post", `/availability/doctors/${indie.doctor.id}/rules`, rule(indie.clinic.id))).status).toBe(404); // an independent doctor
    expect((await h.api().get(`/api/v1${base}`)).status).toBe(401);
  });
});

describe("leave", () => {
  it("is doctor-only; list, add and remove; slots disappear and return", async () => {
    const { org, ownerBearer } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id });
    const base = `/availability/doctors/${d.doctor.id}/leave`;
    const body = { startsAt: at(3, "00:00"), endsAt: at(4, "00:00"), reason: "Conference" };
    expect((await api(ownerBearer, "post", base, body)).status).toBe(404); // an org admin cannot put a doctor on leave
    expect((await api(ownerBearer, "get", base)).status).toBe(404);
    const made = await api(d.bearer, "post", base, body);
    expect(made.status).toBe(201);
    expect(made.body.data.cancelled).toBe(0);
    const slots = (day: number) => h.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${istDate(day)}`).then((r) => r.body.data);
    expect(await slots(3)).toEqual([]);
    expect((await slots(4)).length).toBeGreaterThan(0);
    expect((await api(d.bearer, "get", base)).body.data).toHaveLength(1);
    expect((await api(d.bearer, "delete", `${base}/${made.body.data.exception.id}`)).status).toBe(200);
    expect((await slots(3)).length).toBeGreaterThan(0);
  });

  it("with appointments inside, the doctor must choose: refuse (409 with a count) or cancel them for free", async () => {
    const d = await makeDoctor(h), p1 = await makePatient(h), p2 = await makePatient(h), outside = await makePatient(h);
    const a1 = (await book(h, p1.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const a2 = (await book(h, p2.bearer, bookBody(d, at(3, "14:00"), { mode: "ONLINE", paymentMode: "ONLINE" }))).body.data.id;
    const keep = (await book(h, outside.bearer, bookBody(d, at(5, "09:00")))).body.data.id;
    const base = `/availability/doctors/${d.doctor.id}/leave`;
    const body = { startsAt: at(3, "00:00"), endsAt: at(4, "00:00"), reason: "Family emergency" };

    const refused = await api(d.bearer, "post", base, body);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "SCHEDULE_CONFLICT", details: { conflicts: 2 } });
    expect(await h.prisma.availabilityException.count({ where: { doctorId: d.doctor.id } })).toBe(0);
    expect(await status(a1)).toBe("CONFIRMED");

    const done = await api(d.bearer, "post", base, { ...body, cancelConflicting: true });
    expect(done.status).toBe(201);
    expect(done.body.data.cancelled).toBe(2);
    for (const id of [a1, a2]) {
      const row = await h.prisma.appointment.findUniqueOrThrow({ where: { id }, include: { reservation: true } });
      expect(row).toMatchObject({ status: "CANCELLED", cancelledBy: "DOCTOR", cancelledLate: false, cancelledReason: "Family emergency" });
      expect(row.reservation.status).toBe("RELEASED");
      expect((await h.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: id, type: "appointment.cancelled" } })).payload).toMatchObject({ refundEligible: true });
    }
    expect(await status(keep)).toBe("CONFIRMED"); // outside the leave
    await assertInvariants(h, d.doctor.id);
  });

  it("a consultation already under way blocks leave over it", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(-5), status: "IN_PROGRESS" });
    const r = await api(d.bearer, "post", `/availability/doctors/${d.doctor.id}/leave`, { startsAt: inMin(-30), endsAt: inMin(60), cancelConflicting: true });
    expect(r.body.error.code).toBe("APPOINTMENT_IN_PROGRESS");
  });

  it("rejects nonsense ranges", async () => {
    const d = await makeDoctor(h);
    const base = `/availability/doctors/${d.doctor.id}/leave`;
    for (const body of [
      { startsAt: at(4, "00:00"), endsAt: at(3, "00:00") }, { startsAt: at(-5, "00:00"), endsAt: at(-4, "00:00") },
      { startsAt: at(3, "00:00"), endsAt: at(200, "00:00") }, { startsAt: "tomorrow", endsAt: at(4, "00:00") },
    ]) expect((await api(d.bearer, "post", base, body as object)).status).toBe(400);
  });
});

describe("provider status changes never silently cancel patients' bookings", () => {
  it("a re-verified doctor leaves search and stops taking new bookings, but existing appointments remain fully workable", async () => {
    const city = `Reverify-${randomUUID().slice(0, 5)}`;
    const d = await makeDoctor(h, { city }), p1 = await makePatient(h), p2 = await makePatient(h), p3 = await makePatient(h);
    const future = (await book(h, p1.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const nowAppt = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p3.patient.id, startsAt: inMin(30), status: "CONFIRMED" });
    expect((await h.api().get(`/api/v1/doctors?city=${city}`)).body.data).toHaveLength(1);

    expect((await api(d.bearer, "patch", "/doctors/me", { displayName: "Dr. Renamed Engine" })).body.error.code).toBe("REVERIFICATION_REQUIRED");
    expect((await api(d.bearer, "patch", "/doctors/me", { displayName: "Dr. Renamed Engine", confirmReverification: true })).status).toBe(200);

    expect((await h.api().get(`/api/v1/doctors?city=${city}`)).body.data).toHaveLength(0);
    expect((await book(h, p2.bearer, bookBody(d, at(3, "09:15")))).status).toBe(404);
    expect((await h.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${istDate(3)}`)).status).toBe(404);

    expect((await api(p1.bearer, "get", `/appointments/${future}`)).body.data.status).toBe("CONFIRMED");
    expect((await act(h, d.bearer, nowAppt.id, "check-in")).body.data.status).toBe("CHECKED_IN");
    expect((await act(h, d.bearer, nowAppt.id, "start")).body.data.status).toBe("IN_PROGRESS");
    expect((await act(h, d.bearer, nowAppt.id, "complete")).body.data.status).toBe("COMPLETED");
    expect((await act(h, p1.bearer, future, "cancel")).status).toBe(200); // patients can still cancel
  });

  it("suspending a doctor reports how many bookings are affected and leaves them in place", async () => {
    const d = await makeDoctor(h), p1 = await makePatient(h), p2 = await makePatient(h), p3 = await makePatient(h);
    const a1 = (await book(h, p1.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const a2 = (await book(h, p2.bearer, bookBody(d, at(4, "09:00")))).body.data.id;
    await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p3.patient.id, startsAt: inMin(-600), status: "COMPLETED" }); // history is not "affected"
    const r = await api(await admin(), "post", `/admin/doctors/${d.doctor.id}/review`, { action: "suspend", confirm: true, notes: "Complaint under investigation" });
    expect(r.status).toBe(200);
    expect(r.body.data.affectedAppointments).toBe(2);
    expect(await status(a1)).toBe("CONFIRMED");
    expect(await status(a2)).toBe("CONFIRMED");
    expect((await book(h, (await makePatient(h)).bearer, bookBody(d, at(3, "09:15")))).status).toBe(404);
  });

  it("suspending an organization reports the bookings across its branches", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d1 = await makeDoctor(h, { orgId: org.id }), d2 = await makeDoctor(h, { orgId: org.id });
    const [p1, p2] = [await makePatient(h), await makePatient(h)];
    await book(h, p1.bearer, bookBody(d1, at(3, "09:00")));
    await book(h, p2.bearer, bookBody(d2, at(3, "09:00")));
    const r = await api(await admin(), "post", `/admin/organizations/${org.id}/review`, { action: "suspend", confirm: true, notes: "Licence under review" });
    expect(r.body.data.affectedAppointments).toBe(2);
    expect((await book(h, (await makePatient(h)).bearer, bookBody(d1, at(3, "09:15")))).status).toBe(404);
  });
});

describe("who sees what", () => {
  it("each role gets the minimum it needs, and never contact details or internal ids", async () => {
    const { org, ownerBearer } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id }), desk = await makeStaff(h, org.id, "RECEPTIONIST");
    const p = await makePatient(h);
    const email = (await h.prisma.user.findUniqueOrThrow({ where: { id: p.user.id } })).email!;
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: "Chest pain on exertion" }))).body.data.id;

    const asPatient = (await api(p.bearer, "get", `/appointments/${a}`)).body.data;
    expect(asPatient.reason).toBe("Chest pain on exertion");
    expect(asPatient.patient).toBeUndefined();

    const asDoctor = (await api(d.bearer, "get", `/appointments/${a}`)).body.data;
    expect(asDoctor.reason).toBe("Chest pain on exertion");
    expect(asDoctor.patient.name).toBeTruthy();

    const asDesk = (await api(desk.bearer, "get", `/appointments/${a}`)).body.data;
    expect(asDesk.reason).toBeUndefined(); // reception never sees clinical context
    expect(asDesk.patient.name).toBeTruthy();
    expect((await api(ownerBearer, "get", `/appointments/${a}`)).body.data.reason).toBeUndefined();

    for (const body of [asPatient, asDoctor, asDesk]) {
      const text = JSON.stringify(body);
      for (const secret of [email, p.user.id, d.user.id, "passwordHash", "phone"]) expect(text).not.toContain(secret);
    }
  });

  it("non-participants cannot even learn an appointment exists", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00")))).body.data.id;
    const { org } = await makeVerifiedOrg(h);
    const strangers = [
      (await makePatient(h)).bearer, (await makeDoctor(h)).bearer, (await makeStaff(h, org.id, "RECEPTIONIST")).bearer,
      await mint(h, (await seedUser(h.prisma, "SUPPORT_AGENT")).user.id, "SUPPORT_AGENT"), await admin(),
    ];
    for (const who of strangers) {
      expect((await api(who, "get", `/appointments/${a}`)).status).toBe(404);
      for (const action of ["cancel", "approve", "reject", "check-in", "start", "complete", "no-show", "reschedule"]) {
        const r = await act(h, who, a, action, { reason: "xxxxx", startsAt: at(3, "10:00") }, randomUUID());
        expect(r.status, action).toBe(404);
      }
    }
    expect(await status(a)).toBe("CONFIRMED");
    expect((await h.api().get(`/api/v1/appointments/${a}`)).status).toBe(401);
  });
});

describe("listing", () => {
  it("is scoped to the caller: patients see their own (and dependents'), doctors their patients, staff their organization", async () => {
    const orgA = await makeVerifiedOrg(h), orgB = await makeVerifiedOrg(h);
    const dA = await makeDoctor(h, { orgId: orgA.org.id }), dB = await makeDoctor(h, { orgId: orgB.org.id });
    const deskA = await makeStaff(h, orgA.org.id, "RECEPTIONIST");
    const p1 = await makePatient(h), p2 = await makePatient(h);
    const kid = await h.prisma.patientDependent.create({ data: { patientId: p1.patient.id, fullName: "Kid Fictional", relationship: "child" } });
    const mine = (await book(h, p1.bearer, bookBody(dA, at(3, "09:00")))).body.data.id;
    const kids = (await book(h, p1.bearer, bookBody(dA, at(3, "09:15"), { dependentId: kid.id }))).body.data.id;
    const theirs = (await book(h, p2.bearer, bookBody(dB, at(3, "09:00")))).body.data.id;

    const ids = (r: { body: { data: { id: string }[] } }) => r.body.data.map((x) => x.id).sort();
    expect(ids(await api(p1.bearer, "get", "/appointments"))).toEqual([mine, kids].sort());
    expect(ids(await api(p2.bearer, "get", "/appointments"))).toEqual([theirs]);
    expect(ids(await api(dA.bearer, "get", "/appointments"))).toEqual([mine, kids].sort());
    expect(ids(await api(dB.bearer, "get", "/appointments"))).toEqual([theirs]);

    expect((await api(deskA.bearer, "get", "/appointments")).status).toBe(400); // must name the organization
    expect(ids(await api(deskA.bearer, "get", `/appointments?organizationId=${orgA.org.id}`))).toEqual([mine, kids].sort());
    expect((await api(deskA.bearer, "get", `/appointments?organizationId=${orgB.org.id}`)).status).toBe(404);
    expect(ids(await api(orgB.ownerBearer, "get", `/appointments?organizationId=${orgB.org.id}`))).toEqual([theirs]);
    expect((await api(await admin(), "get", "/appointments")).status).toBe(403);
    expect((await h.api().get("/api/v1/appointments")).status).toBe(401);
  });

  it("filters by status and date and paginates with accurate totals", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const ids: string[] = [];
    for (const s of ["09:00", "09:15", "09:30", "09:45", "10:00"]) ids.push((await book(h, p.bearer, bookBody(d, at(3 + (ids.length % 2), s)))).body.data.id);
    await act(h, p.bearer, ids[0]!, "cancel");
    const all = await api(p.bearer, "get", "/appointments?pageSize=2&page=1");
    expect(all.body.meta.page).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect((await api(p.bearer, "get", "/appointments?status=CANCELLED")).body.data).toHaveLength(1);
    expect((await api(p.bearer, "get", "/appointments?status=CONFIRMED,CANCELLED")).body.data).toHaveLength(5);
    expect((await api(p.bearer, "get", "/appointments?status=BOGUS")).status).toBe(400);
    const day = await api(p.bearer, "get", `/appointments?from=${at(3, "00:00").toISOString()}&to=${at(4, "00:00").toISOString()}`);
    expect(day.body.data.every((a: { startsAt: string }) => new Date(a.startsAt) < at(4, "00:00"))).toBe(true);
    const order = all.body.data.map((a: { startsAt: string }) => a.startsAt);
    expect([...order].sort().reverse()).toEqual(order); // newest first
  });
});

describe("malformed ids are 404s, never 500s", () => {
  it("across appointments, availability, organizations, doctors and admin", async () => {
    const d = await makeDoctor(h), adminBearer = await admin(), { ownerBearer } = await makeVerifiedOrg(h);
    const real = randomUUID();
    const calls: [string, "get" | "post" | "patch" | "delete", string][] = [
      [d.bearer, "get", "/appointments/not-a-uuid"], [d.bearer, "post", "/appointments/xyz/cancel"], [d.bearer, "post", "/appointments/1/approve"],
      [d.bearer, "get", "/availability/doctors/xyz/rules"], [d.bearer, "get", `/availability/doctors/${d.doctor.id}/rules/xyz`.replace("/rules/xyz", "/leave") + "/zzz"],
      [d.bearer, "patch", `/availability/doctors/${d.doctor.id}/rules/xyz`], [d.bearer, "delete", `/availability/doctors/${d.doctor.id}/leave/xyz`],
      [d.bearer, "delete", "/doctors/me/credentials/xyz"],
      [ownerBearer, "get", "/organizations/xyz"], [ownerBearer, "get", `/organizations/${real}/clinics/xyz`], [ownerBearer, "delete", `/organizations/${real}/members/xyz`],
      [ownerBearer, "delete", `/organizations/${real}/invites/xyz`], [ownerBearer, "get", "/organizations/xyz/members"],
      [adminBearer, "get", "/admin/doctors/xyz"], [adminBearer, "post", "/admin/organizations/xyz/review"],
    ];
    for (const [bearer, method, path] of calls) {
      const r = await api(bearer, method, path, method === "get" || method === "delete" ? undefined : {});
      expect(r.status, `${method.toUpperCase()} ${path}`).toBe(404);
    }
    expect((await h.api().get("/api/v1/doctors/not-a-uuid")).status).toBe(404); // a plain 404 for signed-out callers too (only /doctors/me continues to the authenticated routes)
    expect((await h.api().get("/api/v1/clinics/not-a-uuid")).status).toBe(404);
  });
});

describe("search and the slot listing agree", () => {
  it("a doctor appears for a date exactly when the slots endpoint has an open slot for it", async () => {
    const city = `Agree-${randomUUID().slice(0, 5)}`;
    const date = istDate(3);
    const fill = async (d: Awaited<ReturnType<typeof makeDoctor>>, times: string[], st: "CONFIRMED" | "PENDING_PAYMENT", hold?: Date) => {
      const filler = await makePatient(h); // one person cannot hold overlapping appointments with several doctors
      for (const t of times) await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: filler.patient.id, startsAt: at(3, t), status: st, holdExpiresAt: hold });
    };
    const inPerson = Array.from({ length: 16 }, (_, i) => `${String(9 + Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

    const open = await makeDoctor(h, { city });
    const fullyBooked = await makeDoctor(h, { city }); await fill(fullyBooked, inPerson, "CONFIRMED");
    const almostFull = await makeDoctor(h, { city }); await fill(almostFull, inPerson.slice(0, 15), "CONFIRMED");
    const fullyHeld = await makeDoctor(h, { city }); await fill(fullyHeld, inPerson, "PENDING_PAYMENT", inMin(30));
    const lapsedHolds = await makeDoctor(h, { city }); await fill(lapsedHolds, inPerson, "PENDING_PAYMENT", inMin(-30));
    const onLeave = await makeDoctor(h, { city });
    await h.prisma.availabilityException.create({ data: { doctorId: onLeave.doctor.id, startsAt: at(3, "00:00"), endsAt: at(4, "00:00") } });
    const onlineOnly = await makeDoctor(h, { city, noRules: true });
    const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
    await h.prisma.availabilityRule.create({ data: { doctorId: onlineOnly.doctor.id, clinicId: onlineOnly.clinic.id, weekday: wd, startMinute: 840, endMinute: 900, slotMinutes: 30, mode: "ONLINE" } });
    const noRules = await makeDoctor(h, { city, noRules: true });
    const doctors = [open, fullyBooked, almostFull, fullyHeld, lapsedHolds, onLeave, onlineOnly, noRules];

    for (const mode of [undefined, "IN_PERSON", "ONLINE"] as const) {
      const q = mode ? `&mode=${mode}` : "";
      const searched = new Set((await h.api().get(`/api/v1/doctors?city=${city}&date=${date}${q}&pageSize=50`)).body.data.map((x: { id: string }) => x.id));
      const withSlots = new Set<string>();
      for (const d of doctors) {
        const slots = (await h.api().get(`/api/v1/availability/doctors/${d.doctor.id}/slots?date=${date}${q}`)).body.data;
        if (slots.length) withSlots.add(d.doctor.id);
      }
      expect([...searched].sort(), `mode=${mode}`).toEqual([...withSlots].sort());
    }
    // Spot-check the expectations themselves, so agreement is not agreement on nothing.
    const inPersonSearch = new Set((await h.api().get(`/api/v1/doctors?city=${city}&date=${date}&mode=IN_PERSON&pageSize=50`)).body.data.map((x: { id: string }) => x.id));
    expect(inPersonSearch.has(open.doctor.id)).toBe(true);
    expect(inPersonSearch.has(almostFull.doctor.id)).toBe(true);
    expect(inPersonSearch.has(lapsedHolds.doctor.id)).toBe(true);
    for (const closed of [fullyBooked, fullyHeld, onLeave, onlineOnly, noRules]) expect(inPersonSearch.has(closed.doctor.id)).toBe(false);
  });
});

describe("outbox", () => {
  const ALLOWED = new Set(["appointmentId", "status", "from", "doctorId", "clinicId", "patientId", "patientUserId", "doctorUserId", "startsAt", "endsAt", "cancelledBy", "cancelledLate", "refundEligible", "fromStartsAt", "by"]);

  it("events carry ids and times only: never reasons, names or contact details", async () => {
    const d = await makeDoctor(h, { bookingMode: "REQUEST" }), p = await makePatient(h);
    const email = (await h.prisma.user.findUniqueOrThrow({ where: { id: p.user.id } })).email!;
    const a = (await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: "Private symptom description" }))).body.data.id;
    await act(h, d.bearer, a, "approve");
    await act(h, p.bearer, a, "reschedule", { startsAt: at(3, "10:00") }, randomUUID());
    await act(h, p.bearer, a, "cancel", { reason: "Another private reason" });
    const evs = await h.prisma.outboxEvent.findMany({ where: { aggregateId: a } });
    expect(evs.length).toBeGreaterThanOrEqual(5);
    for (const e of evs) {
      for (const k of Object.keys(e.payload as object)) expect(ALLOWED.has(k), `unexpected key ${k} in ${e.type}`).toBe(true);
      const text = JSON.stringify(e.payload);
      for (const secret of ["Private symptom", "Another private", email, "Dr. Engine"]) expect(text).not.toContain(secret);
    }
  });

  it("the relay delivers each event once, in order, and records the delivery", async () => {
    const outbox = h.app.locals.outbox;
    const tag = `relay-${randomUUID().slice(0, 6)}`;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await outbox.add(h.prisma, `test.${tag}`, `${tag}-${i}`, { n: i })).id);
    const seen: string[] = [];
    for (let i = 0; i < 20 && seen.filter((s) => ids.includes(s)).length < 5; i++) await outbox.relayOnce(async (e: { id: string }) => { seen.push(e.id); }, 500);
    expect(seen.filter((s) => ids.includes(s))).toEqual(ids); // creation order
    const rows = await h.prisma.outboxEvent.findMany({ where: { id: { in: ids } } });
    for (const r of rows) expect(r).toMatchObject({ status: "PUBLISHED", attempts: 1 });
    expect(rows.every((r) => r.publishedAt)).toBe(true);
  });

  it("a failing event is retried with backoff, then parked after 10 attempts, without blocking others or being retried forever", async () => {
    const outbox = h.app.locals.outbox;
    const tag = `fail-${randomUUID().slice(0, 6)}`;
    const bad = (await outbox.add(h.prisma, `test.${tag}`, `${tag}-bad`, {})).id;
    const good = (await outbox.add(h.prisma, `test.${tag}`, `${tag}-good`, {})).id;
    let badCalls = 0;
    const publisher = async (e: { id: string }) => { if (e.id === bad) { badCalls++; throw new Error("downstream unavailable"); } };
    let now = new Date();
    for (let i = 0; i < 13; i++) { await outbox.relayOnce(publisher, 5000, now); now = new Date(now.getTime() + 16 * 60_000); } // each round is past the backoff
    expect(badCalls).toBe(10); // attempts 1..10, then never again
    expect(await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id: bad } })).toMatchObject({ status: "FAILED", attempts: 10 });
    expect(await h.prisma.outboxEvent.findUniqueOrThrow({ where: { id: good } })).toMatchObject({ status: "PUBLISHED", attempts: 1 });
  });

  it("two relays running together never deliver the same event twice", async () => {
    const outbox = h.app.locals.outbox;
    const tag = `dup-${randomUUID().slice(0, 6)}`;
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push((await outbox.add(h.prisma, `test.${tag}`, `${tag}-${i}`, { i })).id);
    const delivered: string[] = [];
    const worker = async () => {
      for (let idle = 0; idle < 3;) {
        const r = await outbox.relayOnce(async (e: { id: string }) => { await new Promise((ok) => setTimeout(ok, 2)); delivered.push(e.id); }, 5);
        idle = r.published + r.failed === 0 ? idle + 1 : 0;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const mine = delivered.filter((x) => ids.includes(x));
    expect(mine).toHaveLength(40);
    expect(new Set(mine).size).toBe(40);
  });

  it("an empty queue is a no-op", async () => {
    const outbox = h.app.locals.outbox;
    for (let i = 0; i < 10; i++) if ((await outbox.relayOnce(async () => {}, 500)).published === 0) break;
    expect(await outbox.relayOnce(async () => {}, 500)).toEqual({ published: 0, failed: 0, parked: 0 });
  });
});

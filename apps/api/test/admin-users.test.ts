import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, loginBearer, seedUser } from "./helpers.js";
import { at, book, bookBody, makeDoctor, makePatient } from "./engine-fixtures.js";
import { makeOperator } from "./engagement-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const get = (path: string, bearer?: string) => { const r = h.api().get(`/api/v1${path}`); return bearer ? r.set("Authorization", bearer) : r; };
const post = (path: string, bearer: string, body: object = {}) => h.api().post(`/api/v1${path}`).set("Authorization", bearer).send(body);

describe("looking accounts up", () => {
  it("searches by name, email or phone, and filters by role and status", async () => {
    const agent = await makeOperator(h, "SUPPORT_AGENT");
    const p = await makePatient(h);
    await h.prisma.user.update({ where: { id: p.user.id }, data: { fullName: "Zorbulon Quillfeather", phone: "+919876501234" } });
    const find = async (q: string) => (await get(`/admin/users?q=${encodeURIComponent(q)}`, agent.bearer)).body.data.map((u: { id: string }) => u.id);
    expect(await find("quillfeather")).toEqual([p.user.id]); // case-insensitive
    expect(await find(p.user.email!)).toEqual([p.user.id]);
    expect(await find("98765012")).toEqual([p.user.id]);
    expect(await find("zz-nobody-here")).toEqual([]);
    const row = (await get("/admin/users?q=quillfeather", agent.bearer)).body.data[0];
    expect(Object.keys(row).sort()).toEqual(["createdAt", "email", "fullName", "id", "lastLoginAt", "phone", "role", "status"]); // no password hash, no MFA data
    expect((await get("/admin/users?q=quillfeather&role=DOCTOR", agent.bearer)).body.data).toHaveLength(0);
    expect((await get("/admin/users?q=quillfeather&status=SUSPENDED", agent.bearer)).body.data).toHaveLength(0);
    expect((await get("/admin/users?q=a", agent.bearer)).status).toBe(400); // too short to be a useful search
    expect((await get("/admin/users?role=KING", agent.bearer)).status).toBe(400);
  });

  it("shows a doctor's state and appointment counts, never health information, and audits the view", async () => {
    const agent = await makeOperator(h, "SUPPORT_AGENT");
    const d = await makeDoctor(h), p = await makePatient(h);
    await book(h, p.bearer, { ...bookBody(d, at(3, "09:00")), reason: "private health detail" });
    const r = await get(`/admin/users/${d.user.id}`, agent.bearer);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ role: "DOCTOR", status: "ACTIVE", doctor: { id: d.doctor.id, verificationStatus: "VERIFIED", publiclyBookable: true }, counts: { appointments: 1, upcomingAsDoctor: 1, upcomingAsPatient: 0 }, suspension: null });
    expect(JSON.stringify(r.body)).not.toMatch(/private health detail|passwordHash/);
    expect(await h.prisma.auditLog.count({ where: { action: "user.viewed", entityId: d.user.id, actorId: agent.user.id } })).toBe(1);
    expect((await get(`/admin/users/${p.user.id}`, agent.bearer)).body.data.counts).toMatchObject({ appointments: 1, upcomingAsPatient: 1 });
    expect((await get("/admin/users/11111111-1111-4111-8111-111111111111", agent.bearer)).status).toBe(404);
  });

  it("is closed to patients, doctors and the front desk", async () => {
    const p = await makePatient(h), d = await makeDoctor(h);
    for (const who of [p.bearer, d.bearer]) {
      expect((await get("/admin/users", who)).status).toBe(403);
      expect((await post(`/admin/users/${p.user.id}/suspend`, who, { reason: "no reason at all" })).status).toBe(403);
    }
    expect((await get("/admin/users")).status).toBe(401);
  });
});

describe("suspending and reinstating", () => {
  it("only a platform admin can; a support agent can look but not suspend", async () => {
    const agent = await makeOperator(h, "SUPPORT_AGENT"), admin = await makeOperator(h, "PLATFORM_ADMIN");
    const p = await makePatient(h);
    expect((await post(`/admin/users/${p.user.id}/suspend`, agent.bearer, { reason: "Repeated abuse of staff" })).status).toBe(403);
    expect((await post(`/admin/users/${p.user.id}/suspend`, admin.bearer, { reason: "x" })).status).toBe(400);
    expect((await post(`/admin/users/${p.user.id}/suspend`, admin.bearer, {})).status).toBe(400);
    expect((await post(`/admin/users/${p.user.id}/suspend`, admin.bearer, { reason: "Repeated abuse of staff" })).status).toBe(200);
  });

  it("ends their sessions at once, blocks sign-in, and reinstating brings them back", async () => {
    const admin = await makeOperator(h, "PLATFORM_ADMIN");
    const { user, email, password } = await seedUser(h.prisma, "PATIENT");
    const token = (await loginBearer(h.api, email, password)).body.data.tokens.accessToken as string;
    expect((await get("/users/me", `Bearer ${token}`)).status).toBe(200);

    const s = await post(`/admin/users/${user.id}/suspend`, admin.bearer, { reason: "Fraudulent bookings" });
    expect(s.body.data).toMatchObject({ status: "SUSPENDED", upcoming: { asPatient: 0, asDoctor: 0 } });
    expect((await get("/users/me", `Bearer ${token}`)).status).toBe(401); // the existing session stopped working immediately
    expect((await loginBearer(h.api, email, password)).status).not.toBe(200);
    expect(await h.prisma.session.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);

    const detail = (await get(`/admin/users/${user.id}`, admin.bearer)).body.data;
    expect(detail.status).toBe("SUSPENDED");
    expect(detail.suspension).toMatchObject({ reason: "Fraudulent bookings", by: admin.user.fullName });

    expect((await post(`/admin/users/${user.id}/suspend`, admin.bearer, { reason: "Again, for good measure" })).body.error.code).toBe("ALREADY_SUSPENDED");
    expect((await post(`/admin/users/${user.id}/reinstate`, admin.bearer)).body.data.status).toBe("ACTIVE");
    expect((await loginBearer(h.api, email, password)).status).toBe(200);
    expect((await post(`/admin/users/${user.id}/reinstate`, admin.bearer)).body.error.code).toBe("NOT_SUSPENDED");
    const actions = (await h.prisma.auditLog.findMany({ where: { entity: "User", entityId: user.id } })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["user.suspended", "user.reinstated"]));
  });

  it("refuses to suspend yourself or another platform admin", async () => {
    const a = await makeOperator(h, "PLATFORM_ADMIN"), b = await makeOperator(h, "PLATFORM_ADMIN");
    expect((await post(`/admin/users/${a.user.id}/suspend`, a.bearer, { reason: "Locking myself out" })).body.error.code).toBe("CANNOT_SUSPEND_SELF");
    expect((await post(`/admin/users/${b.user.id}/suspend`, a.bearer, { reason: "Coup attempt" })).body.error.code).toBe("CANNOT_SUSPEND_ADMIN");
    expect((await h.prisma.user.findUniqueOrThrow({ where: { id: b.user.id } })).status).toBe("ACTIVE");
  });

  it("a suspended doctor leaves search and cannot be booked; appointments are NOT cancelled but are counted", async () => {
    const admin = await makeOperator(h, "PLATFORM_ADMIN");
    const d = await makeDoctor(h), p = await makePatient(h), q = await makePatient(h);
    const held = await book(h, p.bearer, bookBody(d, at(3, "09:00")));
    expect((await get(`/doctors/${d.doctor.id}`)).status).toBe(200);

    const s = await post(`/admin/users/${d.user.id}/suspend`, admin.bearer, { reason: "Complaint under investigation" });
    expect(s.body.data.upcoming).toEqual({ asPatient: 0, asDoctor: 1 });
    expect((await get(`/doctors/${d.doctor.id}`)).status).toBe(404);
    expect((await book(h, q.bearer, bookBody(d, at(3, "09:30")))).status).toBe(404);
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: held.body.data.id } })).status).toBe("CONFIRMED"); // a person decides what happens to it

    await post(`/admin/users/${d.user.id}/reinstate`, admin.bearer);
    expect((await get(`/doctors/${d.doctor.id}`)).status).toBe(200);
    expect((await book(h, q.bearer, bookBody(d, at(3, "09:30")))).status).toBe(201);
  });

  it("a doctor who was not verified is not made bookable by being reinstated", async () => {
    const admin = await makeOperator(h, "PLATFORM_ADMIN");
    const d = await makeDoctor(h, { status: "SUBMITTED" });
    await post(`/admin/users/${d.user.id}/suspend`, admin.bearer, { reason: "Pending identity questions" });
    await post(`/admin/users/${d.user.id}/reinstate`, admin.bearer);
    expect((await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctor.id } })).publiclyBookable).toBe(false);
  });

  it("someone suspended before they verified their email stays unverified when reinstated", async () => {
    const admin = await makeOperator(h, "PLATFORM_ADMIN");
    const { user } = await seedUser(h.prisma, "PATIENT");
    await h.prisma.user.update({ where: { id: user.id }, data: { status: "PENDING_VERIFICATION" } });
    await post(`/admin/users/${user.id}/suspend`, admin.bearer, { reason: "Disposable address spam" });
    expect((await post(`/admin/users/${user.id}/reinstate`, admin.bearer)).body.data.status).toBe("PENDING_VERIFICATION");
  });
});

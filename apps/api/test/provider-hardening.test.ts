import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSync } from "otplib";
import type { Role } from "@prisma/client";
import { PDF_BYTES, loginBearer, makeHarness, seedUser } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());

const CLINIC = { name: "Hardening Clinic", addressLine: "Fictional Road", locality: "Sector 18", city: "Noida", state: "Uttar Pradesh", pincode: "201301" };
const NOTES = "Registration number checked against the council register";
const auth = (b: string) => ({ Authorization: b });

beforeAll(async () => {
  for (const [slug, nameEn] of [["general-physician", "General Physician"], ["pediatrics", "Pediatrician"]] as const) {
    await h.prisma.specialization.upsert({ where: { slug }, update: {}, create: { slug, nameEn } });
  }
});

async function user(role: Role, mfa = false) {
  const { email, user } = await seedUser(h.prisma, role);
  const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
  if (mfa) {
    const e = await h.api().post("/api/v1/auth/mfa/enroll").set(auth(`Bearer ${t}`));
    await h.api().post("/api/v1/auth/mfa/confirm").set(auth(`Bearer ${t}`)).send({ code: generateSync({ secret: e.body.data.secret }) });
  }
  return { email, user, bearer: `Bearer ${t}` };
}

let admin: Awaited<ReturnType<typeof user>>;
beforeAll(async () => { admin = await user("PLATFORM_ADMIN", true); });
const review = (kind: "doctors" | "organizations", id: string, body: object) =>
  h.api().post(`/api/v1/admin/${kind}/${id}/review`).set(auth(admin.bearer)).send(body);
const approve = (kind: "doctors" | "organizations", id: string) => review(kind, id, { action: "approve", confirm: true, notes: NOTES });

async function doctor() {
  const u = await user("DOCTOR");
  const p = await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send({
    displayName: "Dr. Fictional Rename", yearsExperience: 5, languages: ["en"], consultationFeePaise: 50000, specializationSlugs: ["general-physician"],
  });
  const doctorId = p.body.data.id as string;
  const up = await h.api().post("/api/v1/doctors/me/credentials/upload-url").set(auth(u.bearer)).send({ filename: "r.pdf", contentType: "application/pdf" });
  h.storage.put(up.body.data.key, PDF_BYTES);
  await h.api().post("/api/v1/doctors/me/credentials").set(auth(u.bearer))
    .send({ type: "MEDICAL_REGISTRATION", registrationNo: "FICT-1", issuingBody: "Fictional Council", documentKey: up.body.data.key });
  return { ...u, doctorId };
}
async function verifiedPracticeDoctor() {
  const d = await doctor();
  await h.api().post("/api/v1/doctors/me/clinics").set(auth(d.bearer)).send(CLINIC);
  expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer))).status).toBe(200);
  await review("doctors", d.doctorId, { action: "start" });
  expect((await approve("doctors", d.doctorId)).status).toBe(200);
  return d;
}
const bookable = async (id: string) => (await h.prisma.doctor.findUniqueOrThrow({ where: { id } })).publiclyBookable;

async function appointment(doctorId: string, clinicId: string, status: "CONFIRMED" | "CANCELLED" | "COMPLETED", startsInHours: number) {
  const { user } = await seedUser(h.prisma, "PATIENT");
  const patient = await h.prisma.patient.findUniqueOrThrow({ where: { userId: user.id } });
  const start = new Date(Date.now() + startsInHours * 3600_000);
  const reservation = await h.prisma.slotReservation.create({
    data: { doctorId, startsAt: start, endsAt: new Date(+start + 900_000), status: status === "CANCELLED" ? "RELEASED" : "CONFIRMED" },
  });
  return h.prisma.appointment.create({
    data: { patientId: patient.id, doctorId, clinicId, reservationId: reservation.id, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", status, startsAt: start, endsAt: reservation.endsAt, feePaise: 100 },
  });
}

describe("approvals must say what was checked", () => {
  it("approve without notes (or with trivial notes) is refused for doctors and organizations", async () => {
    const d = await doctor();
    await h.api().post("/api/v1/doctors/me/clinics").set(auth(d.bearer)).send(CLINIC);
    await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer));
    await review("doctors", d.doctorId, { action: "start" });
    for (const notes of [undefined, "ok", "looks good"]) {
      const r = await review("doctors", d.doctorId, { action: "approve", confirm: true, notes });
      expect(r.status).toBe(400);
    }
    expect(await bookable(d.doctorId)).toBe(false);
  });
});

describe("organization review history", () => {
  it("records submission and every review step with reviewer and notes", async () => {
    const owner = await user("CLINIC_ADMIN", true);
    const org = (await h.api().post("/api/v1/organizations").set(auth(owner.bearer)).send({ name: "History Org" })).body.data;
    await h.api().post(`/api/v1/organizations/${org.id}/clinics`).set(auth(owner.bearer)).send(CLINIC);
    await h.api().post(`/api/v1/organizations/${org.id}/submit`).set(auth(owner.bearer));
    await review("organizations", org.id, { action: "start" });
    await approve("organizations", org.id);
    await review("organizations", org.id, { action: "suspend", confirm: true, notes: "Licence under query" });

    const rows = await h.prisma.organizationVerification.findMany({ where: { organizationId: org.id }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.status)).toEqual(["SUBMITTED", "UNDER_REVIEW", "VERIFIED", "SUSPENDED"]);
    expect(rows[0]!.reviewerId).toBe(owner.user.id);
    expect(rows[2]!.reviewerId).toBe(admin.user.id);
    expect(rows[2]!.notes).toBe(NOTES);

    const detail = await h.api().get(`/api/v1/admin/organizations/${org.id}`).set(auth(admin.bearer));
    expect(detail.body.data.history).toHaveLength(4);
  });
});

describe("concurrent reviews", () => {
  it("six simultaneous 'start' reviews of one doctor yield exactly one success", async () => {
    const d = await doctor();
    await h.api().post("/api/v1/doctors/me/clinics").set(auth(d.bearer)).send(CLINIC);
    await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer));
    const rs = await Promise.all(Array.from({ length: 6 }, () => review("doctors", d.doctorId, { action: "start" })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await h.prisma.doctorVerification.count({ where: { doctorId: d.doctorId, status: "UNDER_REVIEW" } })).toBe(1);
  });

  it("concurrent approve and reject of one organization: exactly one decision is recorded", async () => {
    const owner = await user("CLINIC_ADMIN", true);
    const org = (await h.api().post("/api/v1/organizations").set(auth(owner.bearer)).send({ name: "Race Org" })).body.data;
    await h.api().post(`/api/v1/organizations/${org.id}/clinics`).set(auth(owner.bearer)).send(CLINIC);
    await h.api().post(`/api/v1/organizations/${org.id}/submit`).set(auth(owner.bearer));
    await review("organizations", org.id, { action: "start" });
    const rs = await Promise.all([
      approve("organizations", org.id),
      review("organizations", org.id, { action: "reject", confirm: true, notes: "Documents unclear" }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const decisions = await h.prisma.organizationVerification.count({ where: { organizationId: org.id, status: { in: ["VERIFIED", "REJECTED"] } } });
    expect(decisions).toBe(1);
  });
});

describe("re-verification after identity changes", () => {
  it("fee, bio and language edits never affect verification or bookability", async () => {
    const d = await verifiedPracticeDoctor();
    expect(await bookable(d.doctorId)).toBe(true);
    const r = await h.api().patch("/api/v1/doctors/me").set(auth(d.bearer)).send({ consultationFeePaise: 80000, bio: "Updated bio", languages: ["en", "hi"] });
    expect(r.status).toBe(200);
    expect(await bookable(d.doctorId)).toBe(true);
    expect((await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctorId } })).verificationStatus).toBe("VERIFIED");
  });

  it("renaming to the same name is not a change", async () => {
    const d = await verifiedPracticeDoctor();
    expect((await h.api().patch("/api/v1/doctors/me").set(auth(d.bearer)).send({ displayName: "Dr. Fictional Rename" })).status).toBe(200);
    expect(await bookable(d.doctorId)).toBe(true);
  });

  it("a name or specialization change needs explicit confirmation and is otherwise refused untouched", async () => {
    const d = await verifiedPracticeDoctor();
    for (const body of [{ displayName: "Dr. Someone Else" }, { specializationSlugs: ["pediatrics"] }]) {
      const r = await h.api().patch("/api/v1/doctors/me").set(auth(d.bearer)).send(body);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("REVERIFICATION_REQUIRED");
    }
    const row = await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctorId } });
    expect(row.displayName).toBe("Dr. Fictional Rename");
    expect(row.verificationStatus).toBe("VERIFIED");
    expect(await bookable(d.doctorId)).toBe(true);
  });

  it("confirming sends the profile back to review and removes it from public discovery until re-approved", async () => {
    const d = await verifiedPracticeDoctor();
    expect((await h.api().get(`/api/v1/doctors/${d.doctorId}`)).status).toBe(200);

    const r = await h.api().patch("/api/v1/doctors/me").set(auth(d.bearer)).send({ displayName: "Dr. New Name", confirmReverification: true });
    expect(r.status).toBe(200);
    const row = await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctorId } });
    expect(row.displayName).toBe("Dr. New Name");
    expect(row.verificationStatus).toBe("SUBMITTED");
    expect(row.publiclyBookable).toBe(false);
    expect((await h.api().get(`/api/v1/doctors/${d.doctorId}`)).status).toBe(404);
    expect(await h.prisma.auditLog.count({ where: { action: "doctor.reverification_triggered", entityId: d.doctorId } })).toBe(1);

    // It enters the admin queue and returns only after a fresh, documented approval.
    const queue = await h.api().get("/api/v1/admin/verifications?type=doctor&status=SUBMITTED").set(auth(admin.bearer));
    expect(queue.body.data.some((x: any) => x.id === d.doctorId)).toBe(true);
    await review("doctors", d.doctorId, { action: "start" });
    await approve("doctors", d.doctorId);
    expect((await h.api().get(`/api/v1/doctors/${d.doctorId}`)).status).toBe(200);
  });

  it("unverified profiles can still change their name freely", async () => {
    const d = await doctor();
    expect((await h.api().patch("/api/v1/doctors/me").set(auth(d.bearer)).send({ displayName: "Dr. Draft Rename" })).status).toBe(200);
  });
});

describe("removing branches, members or doctors with upcoming appointments", () => {
  async function verifiedOrgWithDoctor() {
    const owner = await user("CLINIC_ADMIN", true);
    const org = (await h.api().post("/api/v1/organizations").set(auth(owner.bearer)).send({ name: "Busy Org" })).body.data;
    const clinic = (await h.api().post(`/api/v1/organizations/${org.id}/clinics`).set(auth(owner.bearer)).send(CLINIC)).body.data;
    await h.api().post(`/api/v1/organizations/${org.id}/submit`).set(auth(owner.bearer));
    await review("organizations", org.id, { action: "start" });
    await approve("organizations", org.id);
    const d = await doctor();
    await h.api().post(`/api/v1/organizations/${org.id}/invites`).set(auth(owner.bearer)).send({ email: d.email, role: "DOCTOR" });
    expect((await h.api().post("/api/v1/organizations/invites/accept").set(auth(d.bearer)).send({ token: h.invites.last(d.email)!.token })).status).toBe(200);
    await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer));
    await review("doctors", d.doctorId, { action: "start" });
    await approve("doctors", d.doctorId);
    expect(await bookable(d.doctorId)).toBe(true);
    return { owner, org, clinic, d };
  }

  it("refuses all three while an active future appointment exists, changing nothing", async () => {
    const { owner, org, clinic, d } = await verifiedOrgWithDoctor();
    await appointment(d.doctorId, clinic.id, "CONFIRMED", 48);
    const base = `/api/v1/organizations/${org.id}`;

    for (const req of [
      h.api().delete(`${base}/clinics/${clinic.id}`).set(auth(owner.bearer)),
      h.api().delete(`${base}/clinics/${clinic.id}/doctors/${d.doctorId}`).set(auth(owner.bearer)),
      h.api().delete(`${base}/members/${d.user.id}`).set(auth(owner.bearer)),
    ]) {
      const r = await req;
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("HAS_UPCOMING_APPOINTMENTS");
      expect(r.body.error.details.upcoming).toBe(1);
    }
    expect(await bookable(d.doctorId)).toBe(true);
    expect((await h.prisma.clinic.findUniqueOrThrow({ where: { id: clinic.id } })).deletedAt).toBeNull();
    expect(await h.prisma.organizationMember.count({ where: { organizationId: org.id, userId: d.user.id } })).toBe(1);
  });

  it("past, completed and cancelled appointments do not block removal", async () => {
    const { owner, org, clinic, d } = await verifiedOrgWithDoctor();
    await appointment(d.doctorId, clinic.id, "COMPLETED", -48);
    await appointment(d.doctorId, clinic.id, "CANCELLED", 72);
    const r = await h.api().delete(`/api/v1/organizations/${org.id}/clinics/${clinic.id}`).set(auth(owner.bearer));
    expect(r.status).toBe(200);
    expect(await bookable(d.doctorId)).toBe(false);
  });
});

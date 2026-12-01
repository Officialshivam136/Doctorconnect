import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSync } from "otplib";
import type { Role } from "@prisma/client";
import { GOOD_PW, PDF_BYTES, loginBearer, makeHarness, seedUser, uniqueEmail } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());

const CLINIC = { name: "Test Clinic", addressLine: "Sector 18 (fictional)", locality: "Sector 18", city: "Noida", state: "Uttar Pradesh", pincode: "201301" };

beforeAll(async () => {
  for (const [slug, nameEn] of [["general-physician", "General Physician"], ["pediatrics", "Pediatrician"]] as const) {
    await h.prisma.specialization.upsert({ where: { slug }, update: {}, create: { slug, nameEn } });
  }
});

const auth = (b: string) => ({ Authorization: b });

/** Signs in, enrolls MFA and confirms it, returning a bearer token whose session is MFA-verified. */
async function mfaUser(role: Role) {
  const { email, user } = await seedUser(h.prisma, role);
  const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
  const e = await h.api().post("/api/v1/auth/mfa/enroll").set(auth(`Bearer ${t}`));
  await h.api().post("/api/v1/auth/mfa/confirm").set(auth(`Bearer ${t}`)).send({ code: generateSync({ secret: e.body.data.secret }) });
  return { email, user, bearer: `Bearer ${t}` };
}
async function plainUser(role: Role) {
  const { email, user } = await seedUser(h.prisma, role);
  const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
  return { email, user, bearer: `Bearer ${t}` };
}

const profile = (over: object = {}) => ({
  displayName: "Dr. Fictional Test", bio: "Fictional.", yearsExperience: 7, languages: ["en", "hi"],
  consultationFeePaise: 60000, bookingMode: "INSTANT", specializationSlugs: ["general-physician"], ...over,
});

async function addCredential(bearer: string, doctorId: string) {
  const up = await h.api().post("/api/v1/doctors/me/credentials/upload-url").set(auth(bearer)).send({ filename: "reg.pdf", contentType: "application/pdf" });
  expect(up.body.data.key.startsWith(`credentials/${doctorId}/`)).toBe(true);
  h.storage.put(up.body.data.key, PDF_BYTES); // "upload" the file the signed URL would have received
  return h.api().post("/api/v1/doctors/me/credentials").set(auth(bearer))
    .send({ type: "MEDICAL_REGISTRATION", registrationNo: "FICT-12345", issuingBody: "Fictional Medical Council", documentKey: up.body.data.key });
}

/** A doctor with a profile + credential. Pass `practice: true` for an independent practice location. */
async function doctor(opts: { practice?: boolean; submit?: boolean } = {}) {
  const u = await plainUser("DOCTOR");
  const p = await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile());
  expect(p.status).toBe(201);
  const doctorId = p.body.data.id as string;
  expect((await addCredential(u.bearer, doctorId)).status).toBe(201);
  if (opts.practice) expect((await h.api().post("/api/v1/doctors/me/clinics").set(auth(u.bearer)).send(CLINIC)).status).toBe(201);
  if (opts.submit) expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(u.bearer))).status).toBe(200);
  return { ...u, doctorId };
}

let admin: { bearer: string; user: { id: string } };
beforeAll(async () => { admin = await mfaUser("PLATFORM_ADMIN"); });

const review = (kind: "doctors" | "organizations", id: string, body: object, bearer = admin.bearer) =>
  h.api().post(`/api/v1/admin/${kind}/${id}/review`).set(auth(bearer)).send(body);
const bookable = async (id: string) => (await h.prisma.doctor.findUniqueOrThrow({ where: { id } })).publiclyBookable;

async function verifyDoctor(id: string) {
  expect((await review("doctors", id, { action: "start" })).status).toBe(200);
  expect((await review("doctors", id, { action: "approve", confirm: true, notes: "Registration checked on the council register" })).status).toBe(200);
}

describe("doctor onboarding", () => {
  it("only DOCTOR accounts can create a doctor profile", async () => {
    const p = await plainUser("PATIENT");
    expect((await h.api().post("/api/v1/doctors/me").set(auth(p.bearer)).send(profile())).status).toBe(403);
  });

  it("creates an unverified, non-bookable DRAFT and refuses duplicates", async () => {
    const u = await plainUser("DOCTOR");
    const r = await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile());
    expect(r.status).toBe(201);
    expect(r.body.data.verificationStatus).toBe("DRAFT");
    expect(r.body.data.publiclyBookable).toBe(false);
    expect((await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile())).body.error.code).toBe("PROFILE_EXISTS");
  });

  it("cannot self-assign verification or bookability through the API", async () => {
    const u = await plainUser("DOCTOR");
    const id = (await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile({ verificationStatus: "VERIFIED", publiclyBookable: true }))).body.data.id;
    await h.api().patch("/api/v1/doctors/me").set(auth(u.bearer)).send({ verificationStatus: "VERIFIED", publiclyBookable: true, bio: "x".repeat(5) });
    const d = await h.prisma.doctor.findUniqueOrThrow({ where: { id } });
    expect(d.verificationStatus).toBe("DRAFT");
    expect(d.publiclyBookable).toBe(false);
  });

  it("validates specializations, online fee and fee bounds", async () => {
    const u = await plainUser("DOCTOR");
    expect((await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile({ specializationSlugs: ["nope"] }))).status).toBe(400);
    expect((await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile({ offersOnline: true }))).status).toBe(400);
    expect((await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile({ consultationFeePaise: -1 }))).status).toBe(400);
    expect((await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile({ consultationFeePaise: 500.5 }))).status).toBe(400);
  });

  it("submission reports exactly what is missing", async () => {
    const u = await plainUser("DOCTOR");
    await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile());
    const r = await h.api().post("/api/v1/doctors/me/submit").set(auth(u.bearer));
    expect(r.status).toBe(422);
    expect(r.body.error.details.missing).toEqual(["medical registration credential", "clinic or practice location"]);
  });

  it("credentials: cannot reference another doctor's document, never expose storage keys", async () => {
    const a = await doctor();
    const b = await plainUser("DOCTOR");
    await h.api().post("/api/v1/doctors/me").set(auth(b.bearer)).send(profile());
    const stolen = await h.api().post("/api/v1/doctors/me/credentials").set(auth(b.bearer))
      .send({ type: "DEGREE", documentKey: `credentials/${a.doctorId}/some-doc.pdf` });
    expect(stolen.status).toBe(400);
    const list = await h.api().get("/api/v1/doctors/me/credentials").set(auth(a.bearer));
    expect(JSON.stringify(list.body)).not.toContain("documentKey");
    expect(JSON.stringify(list.body)).not.toContain("credentials/");
    expect((await h.api().post("/api/v1/doctors/me/credentials/upload-url").set(auth(a.bearer)).send({ filename: "x.exe", contentType: "application/x-msdownload" })).status).toBe(400);
  });

  it("a medical registration needs number and issuing body", async () => {
    const u = await plainUser("DOCTOR");
    const id = (await h.api().post("/api/v1/doctors/me").set(auth(u.bearer)).send(profile())).body.data.id;
    const r = await h.api().post("/api/v1/doctors/me/credentials").set(auth(u.bearer)).send({ type: "MEDICAL_REGISTRATION", documentKey: `credentials/${id}/a-doc.pdf` });
    expect(r.status).toBe(400);
  });

  it("a complete profile submits once", async () => {
    const d = await doctor({ practice: true, submit: true });
    expect((await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctorId } })).verificationStatus).toBe("SUBMITTED");
    expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer))).body.error.code).toBe("INVALID_TRANSITION");
  });
});

describe("admin verification", () => {
  it("is closed to non-admins and to admins without MFA", async () => {
    const p = await plainUser("PATIENT");
    const d = await plainUser("DOCTOR");
    const noMfa = await plainUser("PLATFORM_ADMIN");
    const support = await mfaUser("SUPPORT_AGENT");
    for (const b of [p.bearer, d.bearer, support.bearer]) {
      expect((await h.api().get("/api/v1/admin/verifications?type=doctor").set(auth(b))).status).toBe(403);
    }
    const r = await h.api().get("/api/v1/admin/verifications?type=doctor").set(auth(noMfa.bearer));
    expect(r.body.error.code).toBe("MFA_REQUIRED");
  });

  it("walks the state machine; there is no shortcut from SUBMITTED to VERIFIED", async () => {
    const d = await doctor({ practice: true, submit: true });
    const q = await h.api().get("/api/v1/admin/verifications?type=doctor").set(auth(admin.bearer));
    expect(q.body.data.some((x: any) => x.id === d.doctorId)).toBe(true);

    const skip = await review("doctors", d.doctorId, { action: "approve", confirm: true, notes: "Registration number checked against the council register" });
    expect(skip.status).toBe(409);
    expect(skip.body.error.code).toBe("INVALID_TRANSITION");
    expect(await bookable(d.doctorId)).toBe(false);

    expect((await review("doctors", d.doctorId, { action: "start" })).body.data.to).toBe("UNDER_REVIEW");
    expect((await review("doctors", d.doctorId, { action: "approve" })).status).toBe(400); // no confirm
    const ok = await review("doctors", d.doctorId, { action: "approve", confirm: true, notes: "Registration checked against council register" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.doctor.verificationStatus).toBe("VERIFIED");
    expect(await bookable(d.doctorId)).toBe(true);
    const hist = await h.prisma.doctorVerification.findMany({ where: { doctorId: d.doctorId }, orderBy: { createdAt: "asc" } });
    expect(hist.map((x) => x.status)).toEqual(["SUBMITTED", "UNDER_REVIEW", "VERIFIED"]);
  });

  it("rejection needs confirmation and a reason; rejected doctors can fix and resubmit", async () => {
    const d = await doctor({ practice: true, submit: true });
    await review("doctors", d.doctorId, { action: "start" });
    expect((await review("doctors", d.doctorId, { action: "reject", confirm: true })).status).toBe(400);
    expect((await review("doctors", d.doctorId, { action: "reject", notes: "Illegible document" })).status).toBe(400);
    expect((await review("doctors", d.doctorId, { action: "reject", confirm: true, notes: "Illegible document" })).status).toBe(200);
    expect(await bookable(d.doctorId)).toBe(false);
    expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer))).status).toBe(200);
  });

  it("suspension immediately removes bookability; reinstatement restores it", async () => {
    const d = await doctor({ practice: true, submit: true });
    await verifyDoctor(d.doctorId);
    expect(await bookable(d.doctorId)).toBe(true);
    expect((await review("doctors", d.doctorId, { action: "suspend", confirm: true })).status).toBe(400);
    expect((await review("doctors", d.doctorId, { action: "suspend", confirm: true, notes: "Complaint under investigation" })).status).toBe(200);
    expect(await bookable(d.doctorId)).toBe(false);
    await review("doctors", d.doctorId, { action: "reinstate", confirm: true });
    expect(await bookable(d.doctorId)).toBe(true);
  });

  it("a verified doctor without any location is not bookable", async () => {
    const d = await doctor({ practice: true, submit: true });
    await verifyDoctor(d.doctorId);
    await h.prisma.doctorClinic.updateMany({ where: { doctorId: d.doctorId }, data: { active: false } });
    // Re-evaluated by the next event that touches the doctor, e.g. suspend then reinstate:
    await review("doctors", d.doctorId, { action: "suspend", confirm: true, notes: "temporary check" });
    await review("doctors", d.doctorId, { action: "reinstate", confirm: true });
    expect(await bookable(d.doctorId)).toBe(false);
  });

  it("opening a review packet is audited and uses signed URLs, not raw storage keys", async () => {
    const d = await doctor({ practice: true, submit: true });
    const r = await h.api().get(`/api/v1/admin/doctors/${d.doctorId}`).set(auth(admin.bearer));
    expect(r.status).toBe(200);
    expect(r.body.data.credentials[0].downloadUrl).toMatch(/^https:\/\//);
    expect(JSON.stringify(r.body)).not.toContain('"documentKey"');
    const log = await h.prisma.auditLog.findFirst({ where: { action: "credential.viewed", entityId: d.doctorId, actorId: admin.user.id } });
    expect(log).toBeTruthy();
  });

  it("every review is written to the audit log", async () => {
    const d = await doctor({ practice: true, submit: true });
    await review("doctors", d.doctorId, { action: "start" });
    const log = await h.prisma.auditLog.findFirst({ where: { action: "doctor.start", entityId: d.doctorId } });
    expect(log?.actorId).toBe(admin.user.id);
  });
});

describe("organizations & tenant isolation", () => {
  async function org(role: "CLINIC_ADMIN" | "HOSPITAL_ADMIN" = "CLINIC_ADMIN") {
    const u = await mfaUser(role);
    const o = await h.api().post("/api/v1/organizations").set(auth(u.bearer)).send({ name: `Org ${Math.random().toString(36).slice(2, 7)}` });
    expect(o.status).toBe(201);
    const c = await h.api().post(`/api/v1/organizations/${o.body.data.id}/clinics`).set(auth(u.bearer)).send(CLINIC);
    expect(c.status).toBe(201);
    return { ...u, orgId: o.body.data.id as string, clinicId: c.body.data.id as string, type: o.body.data.type as string };
  }

  it("only org admins can register an organization; the type follows the role", async () => {
    const p = await plainUser("PATIENT");
    const d = await plainUser("DOCTOR");
    for (const b of [p.bearer, d.bearer]) expect((await h.api().post("/api/v1/organizations").set(auth(b)).send({ name: "Nope" })).status).toBe(403);
    expect((await org("CLINIC_ADMIN")).type).toBe("CLINIC");
    expect((await org("HOSPITAL_ADMIN")).type).toBe("HOSPITAL");
  });

  it("org admin without MFA cannot use organization endpoints", async () => {
    const u = await plainUser("CLINIC_ADMIN");
    const r = await h.api().get("/api/v1/organizations/mine").set(auth(u.bearer));
    expect(r.body.error.code).toBe("MFA_REQUIRED");
  });

  it("organization A cannot see or change anything of organization B", async () => {
    const a = await org();
    const b = await org();
    const base = `/api/v1/organizations/${b.orgId}`;
    const attempts = [
      h.api().get(base).set(auth(a.bearer)),
      h.api().patch(base).set(auth(a.bearer)).send({ name: "Hijacked" }),
      h.api().get(`${base}/clinics`).set(auth(a.bearer)),
      h.api().post(`${base}/clinics`).set(auth(a.bearer)).send(CLINIC),
      h.api().patch(`${base}/clinics/${b.clinicId}`).set(auth(a.bearer)).send({ name: "Hijacked" }),
      h.api().delete(`${base}/clinics/${b.clinicId}`).set(auth(a.bearer)),
      h.api().get(`${base}/members`).set(auth(a.bearer)),
      h.api().get(`${base}/doctors`).set(auth(a.bearer)),
      h.api().get(`${base}/invites`).set(auth(a.bearer)),
      h.api().post(`${base}/invites`).set(auth(a.bearer)).send({ email: uniqueEmail(), role: "RECEPTIONIST" }),
      h.api().post(`${base}/submit`).set(auth(a.bearer)),
      // B's clinic id addressed through A's own organization path must not resolve either.
      h.api().patch(`/api/v1/organizations/${a.orgId}/clinics/${b.clinicId}`).set(auth(a.bearer)).send({ name: "Hijacked" }),
      h.api().delete(`/api/v1/organizations/${a.orgId}/clinics/${b.clinicId}`).set(auth(a.bearer)),
    ];
    for (const r of await Promise.all(attempts)) expect(r.status).toBe(404);
    const untouched = await h.prisma.clinic.findUniqueOrThrow({ where: { id: b.clinicId } });
    expect(untouched.name).toBe(CLINIC.name);
    expect(untouched.deletedAt).toBeNull();
    const mine = await h.api().get("/api/v1/organizations/mine").set(auth(a.bearer));
    expect(mine.body.data.map((o: any) => o.id)).toEqual([a.orgId]);
  });

  it("a submitted organization needs a branch and goes through admin review", async () => {
    const u = await mfaUser("CLINIC_ADMIN");
    const o = (await h.api().post("/api/v1/organizations").set(auth(u.bearer)).send({ name: "Empty Org" })).body.data;
    const empty = await h.api().post(`/api/v1/organizations/${o.id}/submit`).set(auth(u.bearer));
    expect(empty.status).toBe(422);
    await h.api().post(`/api/v1/organizations/${o.id}/clinics`).set(auth(u.bearer)).send(CLINIC);
    expect((await h.api().post(`/api/v1/organizations/${o.id}/submit`).set(auth(u.bearer))).status).toBe(200);
    expect((await review("organizations", o.id, { action: "approve", confirm: true, notes: "Registration number checked against the council register" })).status).toBe(409);
    await review("organizations", o.id, { action: "start" });
    expect((await review("organizations", o.id, { action: "approve", confirm: true, notes: "Registration number checked against the council register" })).body.data.organization.verificationStatus).toBe("VERIFIED");
  });

  describe("staff invitations", () => {
    it("tokens are only delivered out-of-band and are single-use", async () => {
      const a = await org();
      const email = uniqueEmail();
      const inv = await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email, role: "RECEPTIONIST" });
      expect(inv.status).toBe(201);
      const token = h.invites.last(email)!.token;
      expect(JSON.stringify(inv.body)).not.toContain(token);
      const list = await h.api().get(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer));
      expect(JSON.stringify(list.body)).not.toContain(token);
      expect(JSON.stringify(list.body)).not.toContain("tokenHash");
      const stored = await h.prisma.organizationInvite.findFirstOrThrow({ where: { email } });
      expect(stored.tokenHash).not.toBe(token);

      const acc = await h.api().post("/api/v1/organizations/invites/accept-new").send({ token, fullName: "Rita Desk", password: GOOD_PW });
      expect(acc.status).toBe(201);
      expect(acc.body.data.email).toBe(email); // returned so the client can sign the new user in; no session is created by this call
      expect(acc.headers["set-cookie"]).toBeUndefined();
      expect((await h.prisma.user.findUniqueOrThrow({ where: { email } })).role).toBe("RECEPTIONIST");
      const again = await h.api().post("/api/v1/organizations/invites/accept-new").send({ token, fullName: "Rita Desk", password: GOOD_PW });
      expect(again.status).toBe(400);
      expect(again.body.error.code).toBe("INVALID_INVITE");
    });

    it("re-inviting revokes the previous token; revoked and expired tokens fail", async () => {
      const a = await org();
      const email = uniqueEmail();
      await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email, role: "RECEPTIONIST" });
      const first = h.invites.last(email)!.token;
      await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email, role: "RECEPTIONIST" });
      const second = h.invites.last(email)!.token;
      expect((await h.api().post("/api/v1/organizations/invites/accept-new").send({ token: first, fullName: "Rita Desk", password: GOOD_PW })).status).toBe(400);
      await h.prisma.organizationInvite.updateMany({ where: { email, revokedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect((await h.api().post("/api/v1/organizations/invites/accept-new").send({ token: second, fullName: "Rita Desk", password: GOOD_PW })).status).toBe(400);
    });

    it("an invite can only be accepted by the invited email and a fitting account type", async () => {
      const a = await org();
      const doc = await plainUser("DOCTOR");
      const other = await plainUser("DOCTOR");
      await h.api().post("/api/v1/doctors/me").set(auth(doc.bearer)).send(profile());
      await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email: doc.email, role: "DOCTOR" });
      const token = h.invites.last(doc.email)!.token;
      expect((await h.api().post("/api/v1/organizations/invites/accept").set(auth(other.bearer)).send({ token })).body.error.code).toBe("INVALID_INVITE");
      const pat = await plainUser("PATIENT");
      await h.prisma.user.update({ where: { id: pat.user.id }, data: { email: doc.email.toUpperCase() + ".x" } });
      expect((await h.api().post("/api/v1/organizations/invites/accept").set(auth(pat.bearer)).send({ token })).status).toBe(400);
      expect((await h.api().post("/api/v1/organizations/invites/accept").set(auth(doc.bearer)).send({ token })).status).toBe(200);
    });

    it("only the owner may invite administrators; receptionists manage nothing", async () => {
      const a = await org();
      const email = uniqueEmail();
      await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email, role: "RECEPTIONIST" });
      await h.api().post("/api/v1/organizations/invites/accept-new").send({ token: h.invites.last(email)!.token, fullName: "Rita Desk", password: GOOD_PW });
      const rec = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
      const rb = `Bearer ${rec}`;
      const base = `/api/v1/organizations/${a.orgId}`;
      expect((await h.api().get(base).set(auth(rb))).status).toBe(200);
      expect((await h.api().get(`${base}/clinics`).set(auth(rb))).status).toBe(200);
      expect((await h.api().get(`${base}/doctors`).set(auth(rb))).status).toBe(200);
      for (const r of [
        h.api().get(`${base}/members`).set(auth(rb)),
        h.api().get(`${base}/invites`).set(auth(rb)),
        h.api().post(`${base}/invites`).set(auth(rb)).send({ email: uniqueEmail(), role: "RECEPTIONIST" }),
        h.api().post(`${base}/clinics`).set(auth(rb)).send(CLINIC),
        h.api().patch(base).set(auth(rb)).send({ name: "x y" }),
      ]) expect([403]).toContain((await r).status);
      // A receptionist is also locked out of every other tenant.
      const b = await org();
      expect((await h.api().get(`/api/v1/organizations/${b.orgId}/clinics`).set(auth(rb))).status).toBe(404);
      // Receptionists have no medical-record or admin permissions at all.
      expect((await h.api().get("/api/v1/admin/audit-logs").set(auth(rb))).status).toBe(403);
    });
  });

  describe("doctor ↔ organization bookability", () => {
    async function joinedDoctor(a: Awaited<ReturnType<typeof org>>, clinicId?: string) {
      const d = await plainUser("DOCTOR");
      const created = await h.api().post("/api/v1/doctors/me").set(auth(d.bearer)).send(profile());
      const doctorId = created.body.data.id as string;
      await addCredential(d.bearer, doctorId);
      await h.api().post(`/api/v1/organizations/${a.orgId}/invites`).set(auth(a.bearer)).send({ email: d.email, role: "DOCTOR", clinicId });
      const acc = await h.api().post("/api/v1/organizations/invites/accept").set(auth(d.bearer)).send({ token: h.invites.last(d.email)!.token });
      expect(acc.status).toBe(200);
      expect((await h.api().post("/api/v1/doctors/me/submit").set(auth(d.bearer))).status).toBe(200);
      return { ...d, doctorId };
    }

    it("a verified doctor is bookable only while their organization is verified", async () => {
      const a = await org();
      const d = await joinedDoctor(a);
      await verifyDoctor(d.doctorId);
      expect(await bookable(d.doctorId)).toBe(false); // org still unverified

      await h.api().post(`/api/v1/organizations/${a.orgId}/submit`).set(auth(a.bearer));
      await review("organizations", a.orgId, { action: "start" });
      await review("organizations", a.orgId, { action: "approve", confirm: true, notes: "Registration number checked against the council register" });
      expect(await bookable(d.doctorId)).toBe(true);

      await review("organizations", a.orgId, { action: "suspend", confirm: true, notes: "Licence lapsed (test)" });
      expect(await bookable(d.doctorId)).toBe(false);
      await review("organizations", a.orgId, { action: "reinstate", confirm: true });
      expect(await bookable(d.doctorId)).toBe(true);
    });

    it("removing the branch or the member removes bookability", async () => {
      const a = await org();
      const second = (await h.api().post(`/api/v1/organizations/${a.orgId}/clinics`).set(auth(a.bearer)).send({ ...CLINIC, name: "Second Branch" })).body.data.id;
      await h.api().post(`/api/v1/organizations/${a.orgId}/submit`).set(auth(a.bearer));
      await review("organizations", a.orgId, { action: "start" });
      await review("organizations", a.orgId, { action: "approve", confirm: true, notes: "Registration number checked against the council register" });

      const d1 = await joinedDoctor(a, a.clinicId);
      await verifyDoctor(d1.doctorId);
      expect(await bookable(d1.doctorId)).toBe(true);
      expect((await h.api().delete(`/api/v1/organizations/${a.orgId}/clinics/${a.clinicId}`).set(auth(a.bearer))).status).toBe(200);
      expect(await bookable(d1.doctorId)).toBe(false);

      const d2 = await joinedDoctor(a, second);
      await verifyDoctor(d2.doctorId);
      expect(await bookable(d2.doctorId)).toBe(true);
      expect((await h.api().delete(`/api/v1/organizations/${a.orgId}/members/${d2.user.id}`).set(auth(a.bearer))).status).toBe(200);
      expect(await bookable(d2.doctorId)).toBe(false);
    });

    it("detaching a doctor from a branch removes bookability; the owner cannot be removed", async () => {
      const a = await org();
      await h.api().post(`/api/v1/organizations/${a.orgId}/submit`).set(auth(a.bearer));
      await review("organizations", a.orgId, { action: "start" });
      await review("organizations", a.orgId, { action: "approve", confirm: true, notes: "Registration number checked against the council register" });
      const d = await joinedDoctor(a);
      await verifyDoctor(d.doctorId);
      expect(await bookable(d.doctorId)).toBe(true);
      expect((await h.api().delete(`/api/v1/organizations/${a.orgId}/clinics/${a.clinicId}/doctors/${d.doctorId}`).set(auth(a.bearer))).status).toBe(200);
      expect(await bookable(d.doctorId)).toBe(false);
      expect((await h.api().delete(`/api/v1/organizations/${a.orgId}/members/${a.user.id}`).set(auth(a.bearer))).status).toBe(403);
    });
  });
});

describe("registration", () => {
  it("organization admins may self-register; platform roles may not", async () => {
    const ok = await h.api().post("/api/v1/auth/register").send({ email: uniqueEmail(), password: GOOD_PW, fullName: "Clinic Owner", role: "CLINIC_ADMIN" });
    expect(ok.status).toBe(202);
    for (const role of ["PLATFORM_ADMIN", "SUPPORT_AGENT", "RECEPTIONIST"]) {
      const r = await h.api().post("/api/v1/auth/register").send({ email: uniqueEmail(), password: GOOD_PW, fullName: "Someone", role });
      expect(r.status).toBe(400);
    }
  });
});

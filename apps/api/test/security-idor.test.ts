import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { at, book, bookBody, makeDoctor, makePatient, makeStaff, makeVerifiedOrg, mint } from "./engine-fixtures.js";
import { visit } from "./engagement-fixtures.js";

/**
 * Insecure direct object references: every resource belongs to someone, and a DIFFERENT, signed-in, correctly-permissioned user
 * who learns its id must get nothing (404 so ids cannot even be probed, or 403), never data and never a change.
 */
const h = makeHarness();
afterAll(() => h.close());

type World = Awaited<ReturnType<typeof build>>;
let w: World;
async function build() {
  const docA = await makeDoctor(h), docB = await makeDoctor(h);
  const patA = await makePatient(h), patB = await makePatient(h);
  const orgA = await makeVerifiedOrg(h), orgB = await makeVerifiedOrg(h);
  const recepB = await makeStaff(h, orgB.org.id, "RECEPTIONIST");
  const booked = await book(h, patA.bearer, bookBody(docA, at(3, "09:00"), { reason: "private reason A" }));
  const done = await visit(h, docA, patA);
  await h.prisma.prescription.create({ data: { appointmentId: done.id, doctorId: docA.doctor.id, patientId: patA.patient.id, status: "ISSUED", issuedAt: new Date(), content: "x" } }).catch(() => undefined);
  const complaint = await h.api().post("/api/v1/support/complaints").set("Authorization", patA.bearer).send({ category: "OTHER", subject: "Private subject A", description: "private description A" });
  const dep = await h.prisma.patientDependent.create({ data: { patientId: patA.patient.id, fullName: "Private Child A", relationship: "CHILD" } });
  const clinic = await h.prisma.clinic.create({ data: { organizationId: orgA.org.id, name: "Org A Clinic", addressLine: "x", locality: "x", city: "Noida", state: "UP", pincode: "201301" } });
  const rule = await h.prisma.availabilityRule.findFirstOrThrow({ where: { doctorId: docA.doctor.id } });
  return { docA, docB, patA, patB, orgA, orgB, recepB, apptId: booked.body.data.id as string, doneId: done.id, complaintId: complaint.body.data.id as string, depId: dep.id, clinicId: clinic.id, ruleId: rule.id };
}
beforeAll(async () => { w = await build(); }, 120_000);

const as = (bearer: string, method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object) => {
  const r = (h.api() as any)[method](`/api/v1${path}`).set("Authorization", bearer).set("Idempotency-Key", randomUUID());
  return body ? r.send(body) : r;
};
const denied = (r: { status: number; body: unknown }, label: string) => {
  expect([403, 404], `${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`).toContain(r.status);
};
const NOT_THE_VICTIMS = /private reason A|Private subject A|private description A|Private Child A/;

describe("another patient cannot touch my appointment, payment, summary, support request or family", () => {
  it("reads and writes against my appointment are refused", async () => {
    const id = () => w.apptId;
    const cases: [string, "get" | "post" | "put" | "patch" | "delete", string, object?][] = [
      ["read appointment", "get", `/appointments/${id()}`], ["cancel", "post", `/appointments/${id()}/cancel`, {}],
      ["reschedule", "post", `/appointments/${id()}/reschedule`, { startsAt: at(4, "09:00") }], ["accept proposal", "post", `/appointments/${id()}/reschedule-proposal/accept`, {}],
      ["pay", "post", "/payments/orders", { appointmentId: id() }], ["payment status", "get", `/payments/appointments/${id()}`],
      ["video state", "get", `/appointments/${id()}/video`], ["join video", "post", `/appointments/${id()}/video/join`, {}],
      ["read review", "get", `/appointments/${w.doneId}/review`], ["write review", "post", `/appointments/${w.doneId}/review`, { rating: 1 }],
      ["read visit summary", "get", `/appointments/${w.doneId}/prescription`], ["read my support request", "get", `/support/complaints/${w.complaintId}`],
      ["reply to it", "post", `/support/complaints/${w.complaintId}/messages`, { body: "hello" }],
      ["edit my family member", "patch", `/users/me/dependents/${w.depId}`, { fullName: "Hijacked" }], ["delete my family member", "delete", `/users/me/dependents/${w.depId}`],
    ];
    for (const [label, method, path, body] of cases) {
      const r = await as(w.patB.bearer, method, path, body);
      denied(r, label);
      expect(JSON.stringify(r.body), label).not.toMatch(NOT_THE_VICTIMS);
    }
    expect((await h.prisma.appointment.findUniqueOrThrow({ where: { id: w.apptId } })).status).toBe("CONFIRMED"); // nothing changed
    expect((await h.prisma.patientDependent.findUniqueOrThrow({ where: { id: w.depId } })).fullName).toBe("Private Child A");
  });

  it("another patient's lists never contain my records", async () => {
    for (const path of ["/appointments", "/prescriptions", "/support/complaints", "/notifications", "/users/me/dependents"]) {
      const r = await as(w.patB.bearer, "get", path);
      expect(r.status, path).toBe(200);
      expect(JSON.stringify(r.body), path).not.toMatch(NOT_THE_VICTIMS);
      expect(JSON.stringify(r.body), path).not.toContain(w.apptId);
    }
  });
});

describe("a doctor cannot touch another doctor's patients, schedule or notes", () => {
  it("lifecycle actions on a patient who is not theirs are refused", async () => {
    for (const action of ["approve", "check-in", "start", "complete", "no-show"]) denied(await as(w.docB.bearer, "post", `/appointments/${w.apptId}/${action}`, {}), action);
    denied(await as(w.docB.bearer, "post", `/appointments/${w.apptId}/reject`, { reason: "not my patient" }), "reject");
    denied(await as(w.docB.bearer, "post", `/appointments/${w.apptId}/reschedule-proposal`, { startsAt: at(4, "10:00") }), "propose");
    denied(await as(w.docB.bearer, "get", `/appointments/${w.apptId}`), "read");
    denied(await as(w.docB.bearer, "get", `/appointments/${w.doneId}/prescription`), "read notes");
    denied(await as(w.docB.bearer, "put", `/appointments/${w.doneId}/prescription`, { advice: "I was never the doctor" }), "write notes");
    denied(await as(w.docB.bearer, "post", `/appointments/${w.doneId}/prescription/issue`, {}), "issue notes");
    const list = await as(w.docB.bearer, "get", "/appointments");
    expect(JSON.stringify(list.body)).not.toContain(w.apptId);
  });

  it("another doctor's schedule cannot be read or changed", async () => {
    const base = `/availability/doctors/${w.docA.doctor.id}`;
    denied(await as(w.docB.bearer, "get", `${base}/rules`), "list rules");
    denied(await as(w.docB.bearer, "post", `${base}/rules`, { clinicId: w.docA.clinic.id, weekday: 1, startTime: "09:00", endTime: "10:00", slotMinutes: 15, mode: "IN_PERSON" }), "add rule");
    denied(await as(w.docB.bearer, "patch", `${base}/rules/${w.ruleId}`, { slotMinutes: 60 }), "edit rule");
    denied(await as(w.docB.bearer, "delete", `${base}/rules/${w.ruleId}`), "delete rule");
    denied(await as(w.docB.bearer, "get", `${base}/leave`), "list leave");
    denied(await as(w.docB.bearer, "post", `${base}/leave`, { startsAt: at(5, "09:00"), endsAt: at(5, "17:00"), cancelConflicting: true }), "add leave");
    expect(await h.prisma.availabilityRule.count({ where: { id: w.ruleId } })).toBe(1);
    expect((await h.prisma.availabilityRule.findUniqueOrThrow({ where: { id: w.ruleId } })).slotMinutes).not.toBe(60);
  });

  it("a doctor cannot read, report or moderate reviews that are not about them", async () => {
    const review = await h.prisma.review.create({ data: { appointmentId: w.doneId, patientId: w.patA.patient.id, doctorId: w.docA.doctor.id, rating: 2, comment: "about A", status: "PUBLISHED" } });
    denied(await as(w.docB.bearer, "post", `/reviews/${review.id}/report`, { reason: "I dislike this review" }), "report");
    expect(JSON.stringify((await as(w.docB.bearer, "get", "/reviews/mine")).body)).not.toContain("about A");
    denied(await as(w.docB.bearer, "post", `/admin/reviews/${review.id}/hide`, { reason: "I am not a moderator" }), "hide");
  });
});

describe("an organization's staff cannot reach another organization", () => {
  it("members, invitations, branches and bookings of another organization are closed", async () => {
    const org = w.orgA.org.id;
    for (const [label, method, path, body] of [
      ["read org", "get", `/organizations/${org}`], ["rename", "patch", `/organizations/${org}`, { name: "Hijacked" }], ["branches", "get", `/organizations/${org}/clinics`],
      ["add branch", "post", `/organizations/${org}/clinics`, { name: "Mine now", addressLine: "Fictional Road 12", locality: "Sector 18", city: "Noida", state: "Uttar Pradesh", pincode: "201301" }],
      ["edit branch", "patch", `/organizations/${org}/clinics/${w.clinicId}`, { name: "Hijacked" }], ["delete branch", "delete", `/organizations/${org}/clinics/${w.clinicId}`],
      ["members", "get", `/organizations/${org}/members`], ["invite", "post", `/organizations/${org}/invites`, { email: "x@example.test", role: "ADMIN" }],
      ["invites", "get", `/organizations/${org}/invites`], ["doctors", "get", `/organizations/${org}/doctors`], ["submit for verification", "post", `/organizations/${org}/submit`, {}],
    ] as [string, "get" | "post" | "patch" | "delete", string, object?][]) {
      denied(await as(w.orgB.ownerBearer, method, path, body), `owner of B: ${label}`);
      denied(await as(w.recepB.bearer, method, path, body), `receptionist of B: ${label}`);
    }
    const list = await as(w.recepB.bearer, "get", `/appointments?organizationId=${org}`);
    denied(list, "list another org's appointments");
    expect((await h.prisma.organization.findUniqueOrThrow({ where: { id: org } })).name).not.toBe("Hijacked");
  });

  it("a receptionist cannot do what only an owner can, even in their own organization", async () => {
    const own = w.orgB.org.id;
    denied(await as(w.recepB.bearer, "post", `/organizations/${own}/invites`, { email: "y@example.test", role: "ADMIN" }), "invite");
    denied(await as(w.recepB.bearer, "get", `/organizations/${own}/members`), "list members");
    denied(await as(w.recepB.bearer, "patch", `/organizations/${own}`, { name: "Renamed by reception" }), "rename");
  });
});

describe("ids that are not ids", () => {
  it("malformed or unknown ids are a plain 404, never a 500 and never another record", async () => {
    for (const bad of ["not-a-uuid", "0", "../../etc/passwd", "1' OR '1'='1", randomUUID()]) {
      for (const path of [`/appointments/${encodeURIComponent(bad)}`, `/support/complaints/${encodeURIComponent(bad)}`, `/doctors/${encodeURIComponent(bad)}`, `/notifications/${encodeURIComponent(bad)}/read`]) {
        const r = await as(w.patB.bearer, path.endsWith("/read") ? "post" : "get", path, path.endsWith("/read") ? {} : undefined);
        expect(r.status, `${path} -> ${r.status}`).toBe(404);
      }
    }
  });
});

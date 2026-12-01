import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { makeDoctor, makePatient, makeStaff, makeVerifiedOrg } from "./engine-fixtures.js";
import { settleAll } from "./payments-fixtures.js";
import { makeOperator, visit, type Doc, type Pat } from "./engagement-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const get = (path: string, bearer: string) => h.api().get(`/api/v1${path}`).set("Authorization", bearer);
const put = (path: string, bearer: string, body: object) => h.api().put(`/api/v1${path}`).set("Authorization", bearer).send(body);
const post = (path: string, bearer: string, body: object = {}) => h.api().post(`/api/v1${path}`).set("Authorization", bearer).send(body);

const NOTE = { diagnosis: "Seasonal allergic rhinitis", advice: "Rest, fluids, avoid dust.", medicines: [{ name: "Cetirizine 10 mg", dosage: "1 tablet", frequency: "Once at night", duration: "5 days", instructions: "After food" }], followUpOn: "2027-01-15", privateNotes: "Possible asthma history: ask next time." };
const PERSON = (): Promise<[Doc, Pat]> => Promise.all([makeDoctor(h), makePatient(h)]);
const inProgress = (d: Doc, p: Pat) => visit(h, d, p, { daysAgo: 0.01, status: "IN_PROGRESS" });

describe("writing and issuing", () => {
  it("a draft is private to the doctor; issuing shows it to the patient, minus the doctor's private notes", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    const saved = await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    expect(saved.status).toBe(200);
    expect(saved.body.data.prescription).toMatchObject({ status: "DRAFT", version: 1, diagnosis: NOTE.diagnosis, privateNotes: NOTE.privateNotes });
    expect(saved.body.data).toMatchObject({ canEdit: true });

    expect((await get(`/appointments/${a.id}/prescription`, p.bearer)).body.data).toEqual({ prescription: null, canEdit: false }); // the patient sees nothing yet
    expect(await h.prisma.notification.count({ where: { userId: p.user.id, template: "prescription_ready" } })).toBe(0);

    const issued = await post(`/appointments/${a.id}/prescription/issue`, d.bearer);
    expect(issued.body.data.prescription).toMatchObject({ status: "ISSUED", version: 1 });
    expect(issued.body.data.prescription.issuedAt).toBeTruthy();

    const seen = await get(`/appointments/${a.id}/prescription`, p.bearer);
    expect(seen.headers["cache-control"]).toBe("no-store");
    expect(seen.body.data.prescription).toMatchObject({ status: "ISSUED", diagnosis: NOTE.diagnosis, advice: NOTE.advice, medicines: NOTE.medicines, followUpOn: NOTE.followUpOn });
    expect(seen.body.data.prescription.visit).toMatchObject({ appointmentId: a.id, patientName: p.user.fullName, doctor: { name: d.doctor.displayName }, clinic: { name: d.clinic.name } });
    expect(JSON.stringify(seen.body)).not.toMatch(/asthma|privateNotes/); // the doctor's own notes never reach the patient
    expect(seen.body.data.canEdit).toBe(false);
  });

  it("is stored encrypted: neither the diagnosis, a medicine nor the private notes is readable in the database", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    await post(`/appointments/${a.id}/prescription/issue`, d.bearer);
    const row = await h.prisma.prescription.findUniqueOrThrow({ where: { appointmentId: a.id } });
    expect(row.content.startsWith("enc:v1:")).toBe(true);
    expect(row.privateNotes!.startsWith("enc:v1:")).toBe(true);
    expect(JSON.stringify(row)).not.toMatch(/rhinitis|Cetirizine|asthma|dust/i);
  });

  it("tells the patient it is ready without saying what is in it, once, however many times it is issued", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    await Promise.all([1, 2, 3].map(() => post(`/appointments/${a.id}/prescription/issue`, d.bearer)));
    await post(`/appointments/${a.id}/prescription/issue`, d.bearer); // and again
    await settleAll(h);
    expect(await h.prisma.outboxEvent.count({ where: { aggregateId: a.id, type: "prescription.issued" } })).toBe(1);
    const inbox = (await get("/notifications", p.bearer)).body.data.filter((n: { template: string }) => n.template === "prescription_ready");
    expect(inbox).toHaveLength(1);
    expect(inbox[0].appointmentId).toBe(a.id);
    const mail = h.notifier.to(p.user.email!).filter((m) => m.subject === "Your visit summary is ready");
    expect(mail).toHaveLength(1);
    expect(JSON.stringify([inbox.map((n: { title: string; body: string }) => [n.title, n.body]), mail.map((m) => [m.subject, m.text])])).not.toMatch(/rhinitis|Cetirizine|diagnos|prescri|medicine/i); // what the person reads
    expect(await h.prisma.auditLog.count({ where: { action: "prescription.issued", entityId: (await h.prisma.prescription.findUniqueOrThrow({ where: { appointmentId: a.id } })).id } })).toBe(1);
  });

  it("refuses to issue nothing, or something never saved", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    expect((await post(`/appointments/${a.id}/prescription/issue`, d.bearer)).body.error.code).toBe("NO_DRAFT");
    await put(`/appointments/${a.id}/prescription`, d.bearer, { privateNotes: "only my own notes" });
    expect((await post(`/appointments/${a.id}/prescription/issue`, d.bearer)).body.error.code).toBe("EMPTY_PRESCRIPTION");
    expect((await get(`/appointments/${a.id}/prescription`, p.bearer)).body.data.prescription).toBeNull();
  });

  it("validates what the doctor writes", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    const bad: object[] = [
      { medicines: [{ name: "" }] }, { medicines: [{ name: "x", unknown: 1 }] }, { medicines: Array.from({ length: 21 }, () => ({ name: "x" })) },
      { diagnosis: "x".repeat(501) }, { advice: "x".repeat(2001) }, { followUpOn: "2027-02-30" }, { followUpOn: "next week" }, { extra: true },
    ];
    for (const b of bad) expect((await put(`/appointments/${a.id}/prescription`, d.bearer, b)).status, JSON.stringify(b).slice(0, 50)).toBe(400);
    expect((await put(`/appointments/${a.id}/prescription`, d.bearer, { advice: "Drink water." })).status).toBe(200); // everything is optional
  });
});

describe("amending", () => {
  it("can be corrected for 24 hours, the version goes up and the patient is told; after that it is fixed", async () => {
    const [d, p] = await PERSON();
    const a = await inProgress(d, p);
    await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    await post(`/appointments/${a.id}/prescription/issue`, d.bearer);

    const fix = await put(`/appointments/${a.id}/prescription`, d.bearer, { ...NOTE, medicines: [{ name: "Cetirizine 5 mg", frequency: "Once at night" }] });
    expect(fix.body.data.prescription).toMatchObject({ status: "ISSUED", version: 2 });
    expect(fix.body.data.prescription.amendedAt).toBeTruthy();
    expect((await get(`/appointments/${a.id}/prescription`, p.bearer)).body.data.prescription.medicines[0].name).toBe("Cetirizine 5 mg");
    await settleAll(h);
    expect((await get("/notifications", p.bearer)).body.data.map((n: { template: string }) => n.template)).toEqual(expect.arrayContaining(["prescription_ready", "prescription_updated"]));
    expect((await put(`/appointments/${a.id}/prescription`, d.bearer, { privateNotes: "only notes" })).body.error.code).toBe("EMPTY_PRESCRIPTION"); // an issued summary cannot be emptied

    await h.prisma.prescription.update({ where: { appointmentId: a.id }, data: { issuedAt: new Date(Date.now() - 25 * 3_600_000) } });
    const late = await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("LOCKED");
    expect((await get(`/appointments/${a.id}/prescription`, d.bearer)).body.data.canEdit).toBe(false);
  });
});

describe("when it can be written", () => {
  it("only once the visit has started, and for a week after it ends", async () => {
    const [d, p] = await PERSON();
    const upcoming = await visit(h, d, p, { daysAgo: -2, status: "CONFIRMED" });
    expect((await put(`/appointments/${upcoming.id}/prescription`, d.bearer, NOTE)).body.error.code).toBe("NOT_WRITABLE");
    expect((await get(`/appointments/${upcoming.id}/prescription`, d.bearer)).body.data).toMatchObject({ prescription: null, canEdit: false, canWrite: false });
    const done = await visit(h, d, p, { daysAgo: 1 });
    expect((await put(`/appointments/${done.id}/prescription`, d.bearer, NOTE)).status).toBe(200); // completed: fine
    const old = await visit(h, d, p, { daysAgo: 10 });
    expect((await put(`/appointments/${old.id}/prescription`, d.bearer, NOTE)).body.error.code).toBe("NOT_WRITABLE");
  });
});

describe("who can see it", () => {
  it("only the treating doctor and the patient who booked; every other account gets nothing", async () => {
    const [d, p] = await PERSON();
    const other = await makePatient(h), otherDoctor = await makeDoctor(h);
    const a = await inProgress(d, p);
    await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    await post(`/appointments/${a.id}/prescription/issue`, d.bearer);

    const { org } = await makeVerifiedOrg(h);
    const reception = await makeStaff(h, org.id, "RECEPTIONIST");
    const admin = await makeOperator(h, "PLATFORM_ADMIN"), agent = await makeOperator(h, "SUPPORT_AGENT");
    for (const [who, bearer] of [["other patient", other.bearer], ["other doctor", otherDoctor.bearer], ["reception", reception.bearer], ["admin", admin.bearer], ["support", agent.bearer]] as const) {
      const r = await get(`/appointments/${a.id}/prescription`, bearer);
      expect([403, 404], who).toContain(r.status);
      expect(JSON.stringify(r.body), who).not.toMatch(/rhinitis|Cetirizine/);
    }
    expect((await h.api().get(`/api/v1/appointments/${a.id}/prescription`)).status).toBe(401);

    // Writing: the patient is on the visit but is not the doctor; another doctor is not on it at all.
    expect((await put(`/appointments/${a.id}/prescription`, p.bearer, NOTE)).status).toBe(403);
    expect((await put(`/appointments/${a.id}/prescription`, otherDoctor.bearer, NOTE)).status).toBe(404);
    expect((await post(`/appointments/${a.id}/prescription/issue`, otherDoctor.bearer)).status).toBe(404);
    expect((await get("/prescriptions", d.bearer)).status).toBe(403); // the list is the patient's own
  });

  it("a visit booked for a family member names them, and the booking account sees it", async () => {
    const [d, p] = await PERSON();
    const dep = await h.prisma.patientDependent.create({ data: { patientId: p.patient.id, fullName: "Child Sample", relationship: "CHILD" } });
    const a = await visit(h, d, p, { daysAgo: 0.01, status: "IN_PROGRESS", dependentId: dep.id });
    await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE);
    await post(`/appointments/${a.id}/prescription/issue`, d.bearer);
    expect((await get(`/appointments/${a.id}/prescription`, p.bearer)).body.data.prescription.visit.patientName).toBe("Child Sample");
  });

  it("the patient's list holds only issued summaries, newest first, and only their own", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const one = await visit(h, d, p, { daysAgo: 3 }), two = await visit(h, d, p, { daysAgo: 1 }), draft = await visit(h, d, p, { daysAgo: 5 });
    const otherVisit = await visit(h, d, other, { daysAgo: 7 });
    for (const a of [one, two, otherVisit]) { await put(`/appointments/${a.id}/prescription`, d.bearer, NOTE); await post(`/appointments/${a.id}/prescription/issue`, d.bearer); }
    await put(`/appointments/${draft.id}/prescription`, d.bearer, NOTE); // never issued
    await h.prisma.prescription.update({ where: { appointmentId: one.id }, data: { issuedAt: new Date(Date.now() - 3 * 86_400_000) } });

    const list = await get("/prescriptions", p.bearer);
    expect(list.status).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.body.data.map((r: { appointmentId: string }) => r.appointmentId)).toEqual([two.id, one.id]);
    expect(list.body.data[0]).toMatchObject({ doctorName: d.doctor.displayName, diagnosis: NOTE.diagnosis, medicineCount: 1, version: 1 });
    expect(JSON.stringify(list.body)).not.toMatch(/asthma/);
    expect(list.body.meta.page.total).toBe(2);
    expect((await get("/prescriptions", other.bearer)).body.data.map((r: { appointmentId: string }) => r.appointmentId)).toEqual([otherVisit.id]);
    expect((await h.api().get("/api/v1/prescriptions")).status).toBe(401);
  });
});

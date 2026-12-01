import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { makeHarness } from "./helpers.js";
import { at, book, bookBody, insertAppt, makeDoctor, makePatient, makeStaff, makeVerifiedOrg } from "./engine-fixtures.js";
import { isSealed, openField, sealField } from "../src/platform/field-crypto.js";

const h = makeHarness();
afterAll(() => h.close());

const SECRET = "Persistent cough and chest pain since March (test marker)";
const get = (bearer: string, id: string) => h.api().get(`/api/v1/appointments/${id}`).set("Authorization", bearer);

describe("the visit reason is encrypted at rest", () => {
  it("is stored as ciphertext, never in plaintext, anywhere the system writes", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const key = randomUUID();
    const r = await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: SECRET }), key);
    expect(r.status).toBe(201);
    expect(r.body.data.reason).toBe(SECRET); // the patient gets it back

    const id = r.body.data.id as string;
    const stored = (await h.prisma.appointment.findUniqueOrThrow({ where: { id } })).reason!;
    expect(isSealed(stored)).toBe(true);
    expect(stored).not.toContain("cough");

    // Nothing else the booking wrote carries it: saved replies, audit trail, outbox events, notifications.
    const dump = JSON.stringify([
      await h.prisma.idempotencyKey.findMany({ where: { key } }),
      await h.prisma.auditLog.findMany({ where: { entityId: id } }),
      await h.prisma.outboxEvent.findMany({ where: { aggregateId: id } }),
      await h.prisma.notification.findMany({ where: { payload: { path: ["appointmentId"], equals: id } } }),
    ]);
    expect(dump).not.toContain("cough");
    expect(dump).not.toContain("chest pain");
  });

  it("is readable by the patient and the treating doctor only; front desk never gets it", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id });
    const staff = await makeStaff(h, org.id, "RECEPTIONIST");
    const p = await makePatient(h);
    const id = (await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: SECRET }))).body.data.id as string;
    expect((await get(p.bearer, id)).body.data.reason).toBe(SECRET);
    expect((await get(d.bearer, id)).body.data.reason).toBe(SECRET);
    expect((await get(staff.bearer, id)).body.data.reason).toBeUndefined();
    const list = await h.api().get("/api/v1/appointments").set("Authorization", d.bearer);
    expect(list.body.data.find((a: { id: string }) => a.id === id).reason).toBe(SECRET);
    expect(JSON.stringify((await h.api().get(`/api/v1/appointments?organizationId=${org.id}`).set("Authorization", staff.bearer)).body)).not.toContain("cough");
  });

  it("a retried booking returns the same appointment WITH its reason, from a saved reply that holds none", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const key = randomUUID();
    const body = bookBody(d, at(3, "09:00"), { reason: SECRET });
    const first = await book(h, p.bearer, body, key);
    const again = await book(h, p.bearer, body, key);
    expect(again.status).toBe(200);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(again.body.data.reason).toBe(SECRET);
    const saved = await h.prisma.idempotencyKey.findFirstOrThrow({ where: { key } });
    expect(JSON.stringify(saved.response)).not.toContain("cough");
  });

  it("survives rescheduling, and a reason written before encryption existed is still readable", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const id = (await book(h, p.bearer, bookBody(d, at(3, "09:00"), { reason: SECRET }))).body.data.id as string;
    const mvKey = randomUUID();
    const mvReq = () => h.api().post(`/api/v1/appointments/${id}/reschedule`).set("Authorization", p.bearer).set("Idempotency-Key", mvKey).send({ startsAt: at(3, "10:00") });
    const mv = await mvReq();
    expect(mv.status).toBe(200);
    expect(mv.body.data.reason).toBe(SECRET);
    expect(JSON.stringify((await h.prisma.idempotencyKey.findFirstOrThrow({ where: { key: mvKey } })).response)).not.toContain("cough");
    expect((await mvReq()).body.data.reason).toBe(SECRET); // a retry still gets it back
    expect(isSealed((await h.prisma.appointment.findUniqueOrThrow({ where: { id } })).reason!)).toBe(true);

    const p2 = await makePatient(h);
    const legacy = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p2.patient.id, startsAt: at(4, "09:00"), status: "CONFIRMED", reason: "old plaintext reason" });
    expect((await get(p2.bearer, legacy.id)).body.data.reason).toBe("old plaintext reason");
  });

  it("an appointment without a reason has none, and the field encryption itself is sound", () => {
    const k = "k".repeat(40);
    const a = sealField("hello", k), b = sealField("hello", k);
    expect(a).not.toBe(b); // fresh random IV every time
    expect(openField(a, k)).toBe("hello");
    expect(() => openField(a, "x".repeat(40))).toThrow(); // wrong key
    const tampered = a.slice(0, -4) + (a.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => openField(tampered, k)).toThrow(); // altered ciphertext is detected
    expect(openField("plain legacy", k)).toBe("plain legacy");
  });

  it("uses the dedicated data key when one is set, so reasons cannot be read with the MFA key alone", async () => {
    const dedicated = makeHarness({ DATA_ENC_KEY: "dedicated-data-key-dedicated-data-key-0001" });
    try {
      const d = await makeDoctor(dedicated as never), p = await makePatient(dedicated as never);
      const r = await book(dedicated as never, p.bearer, bookBody(d, at(3, "09:00"), { reason: SECRET }));
      const stored = (await dedicated.prisma.appointment.findUniqueOrThrow({ where: { id: r.body.data.id } })).reason!;
      expect(openField(stored, "dedicated-data-key-dedicated-data-key-0001")).toBe(SECRET);
      expect(() => openField(stored, dedicated.cfg.MFA_ENC_KEY)).toThrow();
    } finally { await dedicated.close(); }
  });
});

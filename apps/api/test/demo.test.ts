import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { loadConfig } from "../src/platform/config.js";
import { createLogger } from "../src/platform/logger.js";
import { ensureDemoData } from "../src/demo/seed-demo.js";
import { DEMO_ACCOUNTS, DEMO_EMAIL_DOMAIN, DEMO_PASSWORD } from "../src/demo/accounts.js";
import { makeHarness, testEnv, seedUser, GOOD_PW } from "./helpers.js";
import { startTestDb } from "./pg.js";
import { istDate } from "./engine-fixtures.js";

// The demo world is created in its OWN throwaway database: it adds verified doctors, which other suites must not see.
let db: Awaited<ReturnType<typeof startTestDb>>;
let h: ReturnType<typeof makeHarness>;
beforeAll(async () => {
  db = await startTestDb();
  h = makeHarness({ DATABASE_URL: db.url, DEMO_MODE: "true" });
  await ensureDemoData(h.prisma, h.cfg, createLogger("silent"));
}, 240_000);
afterAll(async () => { await h?.close(); await db?.stop(); });

const login = (email: string, password = DEMO_PASSWORD) => h.api().post("/api/v1/auth/login").send({ email, password });
const as = async (role: string) => {
  const r = await login(DEMO_ACCOUNTS.find((a) => a.role === role)!.email);
  expect(r.status, role).toBe(200);
  return { token: `Bearer ${r.body.data.tokens.accessToken}`, body: r.body.data };
};
const get = (path: string, token?: string) => { const r = h.api().get(`/api/v1${path}`); return token ? r.set("Authorization", token) : r; };

describe("configuration", () => {
  it("is refused in production, where it would publish shared sample accounts", () => {
    const prod = { ...testEnv({ DEMO_MODE: "true", NODE_ENV: "production" }) } as NodeJS.ProcessEnv;
    expect(() => loadConfig(prod)).toThrow(/DEMO_MODE/);
  });
});

describe("/meta", () => {
  it("lists the sample accounts in a demo, and reveals nothing otherwise", async () => {
    const demo = (await get("/meta")).body.data;
    expect(demo.demo).toBe(true);
    expect(demo.password).toBe(DEMO_PASSWORD);
    expect("forwardedFor" in demo).toBe(true); // the raw proxy chain, to choose TRUST_PROXY_HOPS from
    expect(typeof demo.yourIp).toBe("string"); // lets whoever deploys check that the proxy setting identifies visitors correctly
    expect(demo.accounts.map((a: { role: string }) => a.role).sort()).toEqual(["CLINIC_ADMIN", "DOCTOR", "PATIENT", "PLATFORM_ADMIN", "SUPPORT_AGENT"]);

    const plain = makeHarness(); // an ordinary deployment
    try {
      const r = await plain.api().get("/api/v1/meta");
      expect(r.body.data).toEqual({ demo: false });
      expect(JSON.stringify(r.body)).not.toContain(DEMO_PASSWORD);
      expect(JSON.stringify(r.body)).not.toContain("yourIp");
    } finally { await plain.close(); }
  });
});

describe("the sample world", () => {
  it("is created once, and only sample (fictional) addresses exist", async () => {
    expect(await ensureDemoData(h.prisma, h.cfg, createLogger("silent"))).toBe(false); // second start: nothing more is added
    expect(await h.prisma.doctor.count()).toBe(7);
    const emails = (await h.prisma.user.findMany({ select: { email: true } })).map((u) => u.email!);
    expect(emails.every((e) => e.endsWith(DEMO_EMAIL_DOMAIN))).toBe(true);
  });

  it("shows six verified doctors in search with real averages, and keeps the one awaiting verification out", async () => {
    const r = await get("/doctors?pageSize=20");
    expect(r.body.data).toHaveLength(6);
    const asha = r.body.data.find((d: { name: string }) => d.name === "Dr. Asha Verma");
    expect(asha.rating).toEqual({ average: 4.7, count: 3 });
    expect(r.body.data.map((d: { name: string }) => d.name)).not.toContain("Dr. Vikram Sethi");
    expect((await get("/doctors?q=Verma")).body.data).toHaveLength(1);
  });

  it("offers real open times, and a patient can book one", async () => {
    const asha = (await get("/doctors?q=Asha")).body.data[0];
    const pub = (await get(`/doctors/${asha.id}`)).body.data;
    const clinicId = pub.clinics[0].id;
    const from = istDate(3);
    const slots = (await get(`/availability/doctors/${asha.id}/slots?clinicId=${clinicId}&date=${from}&days=3&mode=IN_PERSON`)).body.data;
    expect(slots.length).toBeGreaterThan(10);
    const { token } = await as("PATIENT");
    const book = await h.api().post("/api/v1/appointments").set("Authorization", token).set("Idempotency-Key", randomUUID())
      .send({ doctorId: asha.id, clinicId, startsAt: slots[0].startsAt, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC" });
    expect(book.status).toBe(201);
  });
});

describe("signing in to the sample accounts", () => {
  it("every role signs in with the published password and is NOT sent to two-step set-up", async () => {
    for (const a of DEMO_ACCOUNTS) {
      const r = await login(a.email);
      expect(r.status, a.role).toBe(200);
      expect(r.body.data.mfaEnrollmentRequired, a.role).toBeFalsy();
    }
    expect((await login(DEMO_ACCOUNTS[0]!.email, "wrong-password-here")).status).toBe(401);
  });

  it("the privileged accounts can use their screens straight away", async () => {
    const admin = await as("PLATFORM_ADMIN"), agent = await as("SUPPORT_AGENT"), clinic = await as("CLINIC_ADMIN");
    expect((await get("/admin/overview", admin.token)).status).toBe(200);
    expect((await get("/admin/verifications?type=doctor", admin.token)).body.data.map((d: { displayName: string }) => d.displayName)).toContain("Dr. Vikram Sethi");
    const queue = await get("/admin/complaints?status=OPEN", agent.token);
    expect(queue.body.data.map((c: { subject: string }) => c.subject)).toContain("Question about my receipt");
    expect((await get("/organizations/mine", clinic.token)).body.data).toHaveLength(1);
  });

  it("the demo patient has a visit summary to read, an unreviewed visit, notifications and a family member", async () => {
    const { token } = await as("PATIENT");
    const rx = await get("/prescriptions", token);
    expect(rx.body.data).toHaveLength(1);
    expect(rx.body.data[0]).toMatchObject({ doctorName: "Dr. Asha Verma", diagnosis: "Seasonal allergic rhinitis", medicineCount: 1 });
    const detail = await get(`/appointments/${rx.body.data[0].appointmentId}/prescription`, token);
    expect(JSON.stringify(detail.body)).not.toContain("private note"); // the doctor's private note is not shown
    expect((await get(`/appointments/${rx.body.data[0].appointmentId}/review`, token)).body.data).toMatchObject({ canReview: true, review: null });
    expect((await get("/notifications", token)).body.meta.unread).toBe(2);
    expect((await get("/users/me/dependents", token)).body.data.map((d: { fullName: string }) => d.fullName)).toEqual(["Aarav Rao"]);
  });

  it("the demo doctor sees today's work and can open the visit notes", async () => {
    const { token } = await as("DOCTOR");
    const upcoming = await get("/appointments?status=CONFIRMED&pageSize=20", token);
    expect(upcoming.body.data.length).toBeGreaterThanOrEqual(2);
    const done = await get("/appointments?status=COMPLETED&pageSize=20", token);
    expect(done.body.data.some((a: { patient: { name: string } }) => a.patient.name === "Ananya Rao")).toBe(true);
  });
});

describe("protecting the shared accounts", () => {
  it("visitors cannot change two-step verification or suspend a demo account", async () => {
    const admin = await as("PLATFORM_ADMIN");
    const enroll = await h.api().post("/api/v1/auth/mfa/enroll").set("Authorization", admin.token);
    expect(enroll.status).toBe(403);
    expect(enroll.body.error.code).toBe("DEMO_READ_ONLY");
    const patientId = (await h.prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS[0]!.email } })).id;
    const sus = await h.api().post(`/api/v1/admin/users/${patientId}/suspend`).set("Authorization", admin.token).send({ reason: "Trying to break the demo" });
    expect(sus.status).toBe(403);
    expect(sus.body.error.code).toBe("DEMO_READ_ONLY");
    expect((await login(DEMO_ACCOUNTS[0]!.email)).status).toBe(200); // still works
  });

  it("an ordinary (non-demo) deployment keeps two-step set-up for privileged accounts", async () => {
    const plain = makeHarness();
    try {
      const { email } = await seedUser(plain.prisma, "PLATFORM_ADMIN");
      const r = await plain.api().post("/api/v1/auth/login").send({ email, password: GOOD_PW });
      expect(r.body.data.mfaEnrollmentRequired).toBe(true);
    } finally { await plain.close(); }
  });
});

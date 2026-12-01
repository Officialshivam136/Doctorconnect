/**
 * END-TO-END TEST HARNESS. Not production code and never deployed.
 *
 * Starts the REAL application (real routes, real services, real Postgres with every migration) with capturing providers
 * for SMS/email/payments/storage, the real background jobs at a fast pace, and a few test-only control routes under
 * /__e2e that let a browser test read the codes it would otherwise receive by SMS or email, and create fixtures.
 * The control routes exist only in this script.
 */
import express from "express";
import { PrismaClient } from "@prisma/client";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/platform/config.js";
import { createLogger } from "../src/platform/logger.js";
import { IntervalScheduler, type Job } from "../src/platform/jobs.js";
import { CapturingInviteSender, CapturingOtpSender } from "../src/adapters/notify.js";
import { CapturingNotificationSender } from "../src/adapters/notification-sender.js";
import { MockGateway } from "../src/adapters/payments.js";
import { MockScanner } from "../src/adapters/scanner.js";
import { MockStorage } from "../src/adapters/storage.js";
import { hashPassword } from "../src/modules/auth/crypto.js";
import { startTestDb } from "../test/pg.js";

const PORT = Number(process.env.E2E_API_PORT ?? 4010);
const WEB = process.env.E2E_WEB_ORIGIN ?? "http://localhost:3010";
const PASSWORD = "correct-horse-battery";

const db = await startTestDb();
const cfg = loadConfig({
  NODE_ENV: "test", DATABASE_URL: db.url, PORT: String(PORT), APP_BASE_URL: WEB, CORS_ORIGINS: WEB, COOKIE_SECURE: "false", RATE_LIMIT_ENABLED: "false", LOG_LEVEL: "silent",
  JWT_ACCESS_SECRET: "e2e-access-secret-e2e-access-secret-123456", OTP_HMAC_SECRET: "e2e-otp-secret-e2e-otp-secret-12345678", MFA_ENC_KEY: "e2e-mfa-key-e2e-mfa-key-e2e-mfa-key-1234",
} as NodeJS.ProcessEnv);
const prisma = new PrismaClient({ datasourceUrl: db.url });
const otp = new CapturingOtpSender();
const invites = new CapturingInviteSender();
const gateway = new MockGateway();
const notifier = new CapturingNotificationSender();
const logger = createLogger("silent");
const app = createApp({ prisma, cfg, logger, otpSender: otp, inviteSender: invites, storage: new MockStorage(), scanner: new MockScanner(), gateway, notifier });

for (const [slug, nameEn, nameHi] of [["general-physician", "General Physician", "सामान्य चिकित्सक"], ["cardiology", "Cardiologist", "हृदय रोग विशेषज्ञ"], ["dermatology", "Dermatologist", "त्वचा रोग विशेषज्ञ"]] as const) {
  await prisma.specialization.upsert({ where: { slug }, update: {}, create: { slug, nameEn, nameHi } });
}

// ───────────── test-only control routes ─────────────
const control = express.Router();
control.use(express.json());
const uniq = () => Math.random().toString(36).slice(2, 8);

control.get("/otp", (req, res) => { const m = otp.last(String(req.query.target)); m ? res.json({ code: m.code }) : res.status(404).json({ error: "no code sent to that target yet" }); });
control.get("/invite", (req, res) => { const m = invites.last(String(req.query.email)); m ? res.json({ token: m.token }) : res.status(404).json({ error: "no invitation sent to that address" }); });

/** A doctor with a schedule. verified=true makes them bookable immediately; otherwise they start as a draft needing review. */
control.post("/seed/doctor", async (req, res) => {
  const b = req.body as { name?: string; feeRupees?: number; onlineFeeRupees?: number; bookingMode?: "INSTANT" | "REQUEST"; verified?: boolean; city?: string; clinicName?: string };
  const id = uniq();
  const email = `doc-${id}@example.test`;
  const user = await prisma.user.create({ data: { email, fullName: b.name ?? `Dr. E2E ${id}`, role: "DOCTOR", status: "ACTIVE", passwordHash: await hashPassword(PASSWORD) } });
  const spec = await prisma.specialization.findUniqueOrThrow({ where: { slug: "general-physician" } });
  const doctor = await prisma.doctor.create({
    data: {
      userId: user.id, displayName: b.name ?? `Dr. E2E ${id}`, yearsExperience: 9, languages: ["en", "hi"], consultationFeePaise: (b.feeRupees ?? 500) * 100,
      onlineFeePaise: (b.onlineFeeRupees ?? 300) * 100, offersOnline: true, payAtClinicEnabled: true, bookingMode: b.bookingMode ?? "INSTANT",
      verificationStatus: b.verified === false ? "DRAFT" : "VERIFIED", publiclyBookable: b.verified !== false, specializations: { create: { specializationId: spec.id, isPrimary: true } },
    },
  });
  const clinic = await prisma.clinic.create({ data: { name: b.clinicName ?? `E2E Clinic ${id}`, addressLine: "Fictional Road", locality: "Sector 18", city: b.city ?? "Noida", state: "Uttar Pradesh", pincode: "201301" } });
  await prisma.doctorClinic.create({ data: { doctorId: doctor.id, clinicId: clinic.id } });
  for (let weekday = 0; weekday <= 6; weekday++) {
    await prisma.availabilityRule.createMany({ data: [
      { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 540, endMinute: 780, slotMinutes: 15, mode: "IN_PERSON" },
      { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 840, endMinute: 960, slotMinutes: 30, mode: "ONLINE" },
    ] });
  }
  res.json({ email, password: PASSWORD, doctorId: doctor.id, name: doctor.displayName });
});

control.post("/seed/admin", async (req, res) => {
  const email = `admin-${uniq()}@example.test`;
  await prisma.user.create({ data: { email, fullName: (req.body as { name?: string } | undefined)?.name ?? "E2E Platform Admin", role: "PLATFORM_ADMIN", status: "ACTIVE", passwordHash: await hashPassword(PASSWORD) } });
  res.json({ email, password: PASSWORD });
});

/** A visit that has already happened (or is under way) for the patient with this phone number, so a test can exercise reviews and visit summaries. */
control.post("/seed/visit", async (req, res) => {
  const b = req.body as { phone: string; doctorId: string; status?: "COMPLETED" | "IN_PROGRESS"; daysAgo?: number };
  const user = await prisma.user.findUniqueOrThrow({ where: { phone: `+91${b.phone}` }, include: { patient: true } });
  const doctorId = b.doctorId;
  const clinicId = (await prisma.doctorClinic.findFirstOrThrow({ where: { doctorId } })).clinicId;
  const startsAt = new Date(Date.now() - (b.daysAgo ?? 2) * 86_400_000);
  const endsAt = new Date(startsAt.getTime() + 15 * 60_000);
  const reservation = await prisma.slotReservation.create({ data: { doctorId, startsAt, endsAt, status: "CONFIRMED" } });
  const a = await prisma.appointment.create({
    data: { patientId: user.patient!.id, doctorId, clinicId, reservationId: reservation.id, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", status: b.status ?? "COMPLETED", startsAt, endsAt, feePaise: 50000 },
  });
  res.json({ appointmentId: a.id });
});

control.post("/seed/support-agent", async (_req, res) => {
  const email = `agent-${uniq()}@example.test`;
  await prisma.user.create({ data: { email, fullName: "E2E Support Agent", role: "SUPPORT_AGENT", status: "ACTIVE", passwordHash: await hashPassword(PASSWORD) } });
  res.json({ email, password: PASSWORD });
});

/** The browser cannot upload to the mock storage (there is no real bucket), so tests attach an already-scanned credential directly. */
control.post("/attach-credential", async (req, res) => {
  const email = String((req.body as { email: string }).email);
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { doctor: true } });
  const d = user.doctor!;
  await prisma.doctorCredential.create({ data: { doctorId: d.id, type: "MEDICAL_REGISTRATION", registrationNo: "E2E-12345", issuingBody: "Fictional Medical Council", documentKey: `credentials/${d.id}/e2e.pdf`, scanStatus: "CLEAN", scannedAt: new Date() } });
  res.json({ ok: true });
});

control.get("/appointment-status", async (req, res) => {
  const a = await prisma.appointment.findUnique({ where: { id: String(req.query.id) }, select: { status: true } });
  res.json({ status: a?.status ?? null });
});

const root = express();
root.get("/healthz", (_req, res) => res.json({ status: "ok" }));
root.use("/__e2e", control);
root.use(app);

// The real jobs, run quickly so refunds and notifications settle within a test's patience.
const jobs = (app.locals.jobs as Job[]).map((j) => ({ ...j, everyMs: Math.min(j.everyMs, 400) }));
const scheduler = new IntervalScheduler(logger);
await scheduler.start(jobs);

const server = root.listen(PORT, () => console.log(`E2E API ready on :${PORT}`));
const stop = async () => { server.close(); await scheduler.stop(); await prisma.$disconnect(); await db.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

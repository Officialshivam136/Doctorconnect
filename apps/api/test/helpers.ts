import { PrismaClient, type Role } from "@prisma/client";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { createApp, type Deps } from "../src/app.js";
import { loadConfig } from "../src/platform/config.js";
import { createLogger } from "../src/platform/logger.js";
import { CapturingInviteSender, CapturingOtpSender } from "../src/adapters/notify.js";
import { MockStorage } from "../src/adapters/storage.js";
import { MockScanner } from "../src/adapters/scanner.js";
import { MockGateway } from "../src/adapters/payments.js";
import { CapturingNotificationSender } from "../src/adapters/notification-sender.js";
import { hashPassword } from "../src/modules/auth/crypto.js";

export const testEnv = (over: Record<string, string> = {}) => ({
  NODE_ENV: "test",
  DATABASE_URL: process.env.DATABASE_URL!,
  JWT_ACCESS_SECRET: "test-access-secret-test-access-secret-1234",
  OTP_HMAC_SECRET: "test-otp-secret-test-otp-secret-123456",
  MFA_ENC_KEY: "test-mfa-key-test-mfa-key-test-mfa-key",
  RATE_LIMIT_ENABLED: "false",
  ONLINE_CONSULTS_ENABLED: "true", // most suites exercise online booking; the flag-off behaviour has its own tests
  LOG_LEVEL: "silent",
  ...over,
});

export function makeHarness(over: Record<string, string> = {}, extra: Partial<Deps> = {}) {
  const cfg = loadConfig(testEnv(over) as any);
  const prisma = new PrismaClient({ datasourceUrl: cfg.DATABASE_URL });
  const sender = new CapturingOtpSender();
  const invites = new CapturingInviteSender();
  const storage = extra.storage instanceof MockStorage ? extra.storage : new MockStorage();
  // A test may inject another gateway (e.g. the real Razorpay adapter over a fake HTTP layer); the type stays the mock for convenience.
  const gateway = (extra.gateway ?? new MockGateway()) as MockGateway;
  const notifier = extra.notifier instanceof CapturingNotificationSender ? extra.notifier : new CapturingNotificationSender();
  const app = createApp({ prisma, cfg, logger: createLogger("silent"), otpSender: sender, inviteSender: invites, storage, scanner: new MockScanner(), ...extra, gateway, notifier });
  return { app, prisma, sender, invites, storage, gateway, notifier, cfg, api: () => request(app), close: () => prisma.$disconnect() };
}

/** A minimal file that passes the content check: it starts like a PDF. */
export const PDF_BYTES = Buffer.from("%PDF-1.4\n% fictional test document\n");

export const uniqueEmail = () => `u-${randomUUID().slice(0, 8)}@example.test`;
export const uniquePhone = () => `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
export const GOOD_PW = "correct-horse-battery";

/** Creates an ACTIVE user directly in the DB (bypasses registration) and returns credentials. */
export async function seedUser(prisma: PrismaClient, role: Role, over: { mfa?: boolean } = {}) {
  const email = uniqueEmail();
  const user = await prisma.user.create({
    data: {
      email, fullName: `Test ${role}`, role, status: "ACTIVE",
      passwordHash: await hashPassword(GOOD_PW),
      ...(role === "PATIENT" && { patient: { create: {} } }),
    },
  });
  return { user, email, password: GOOD_PW };
}

export async function loginBearer(api: ReturnType<typeof makeHarness>["api"], email: string, password = GOOD_PW) {
  const res = await api().post("/api/v1/auth/login").send({ email, password });
  return res;
}

import { z } from "zod";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const opt = z.string().trim().min(1).optional();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: opt,
  APP_BASE_URL: z.string().default("http://localhost:3000"),
  JWT_ACCESS_SECRET: z.string().min(32, "JWT_ACCESS_SECRET must be >= 32 chars"),
  OTP_HMAC_SECRET: z.string().min(32),
  MFA_ENC_KEY: z.string().min(32),
  // Encrypts the visit reason at rest. Optional: falls back to MFA_ENC_KEY. A dedicated key lets the two be rotated separately.
  DATA_ENC_KEY: z.string().min(32).optional().or(z.literal("").transform(() => undefined)),
  ACCESS_TTL_SEC: z.coerce.number().default(900),
  REFRESH_TTL_DAYS: z.coerce.number().default(30),
  OTP_TTL_SEC: z.coerce.number().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().default(5),
  OTP_MAX_REQUESTS_PER_10_MIN: z.coerce.number().default(5),
  LOGIN_MAX_FAILURES: z.coerce.number().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().default(15),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: bool.default(false),
  RATE_LIMIT_ENABLED: bool.default(true),
  SEND_LIMIT_PER_10_MIN: z.coerce.number().int().min(1).max(1000).default(10), // per client address, for endpoints that send an SMS or email
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1), // reverse proxies in front of the API (0 = none)
  SMS_PROVIDER: z.enum(["console", "msg91"]).default("console"),
  EMAIL_PROVIDER: z.enum(["console", "ses"]).default("console"),
  STORAGE_PROVIDER: z.enum(["mock", "s3"]).default("mock"),
  AWS_REGION: z.string().default("ap-south-1"),
  SES_FROM_ADDRESS: opt,
  SCANNER_PROVIDER: z.enum(["mock", "clamav"]).default("mock"),
  CLAMAV_HOST: z.string().default("localhost"),
  CLAMAV_PORT: z.coerce.number().int().default(3310),
  S3_BUCKET: opt,
  S3_KMS_KEY_ID: opt,
  MSG91_AUTH_KEY: opt,
  MSG91_TEMPLATE_ID: opt,
  // JSON map of notification template name to its DLT-approved MSG91 flow template id. Templates without an id are never sent by SMS.
  MSG91_SMS_TEMPLATES: opt,
  // Payments
  PAYMENT_PROVIDER: z.enum(["mock", "razorpay"]).default("mock"),
  RAZORPAY_KEY_ID: opt,
  RAZORPAY_KEY_SECRET: opt,
  RAZORPAY_WEBHOOK_SECRET: opt,
  // Refund policy (percent of the amount paid). A provider-side cancellation, rejection or expiry is always refunded in full.
  LATE_CANCEL_REFUND_PERCENT: z.coerce.number().int().min(0).max(100).default(50),
  NO_SHOW_REFUND_PERCENT: z.coerce.number().int().min(0).max(100).default(0),
  // Platform commission recorded in the settlement ledger, in basis points. 0 until the business sets it.
  PLATFORM_COMMISSION_BPS: z.coerce.number().int().min(0).max(5000).default(0),
  // Background jobs: interval runs in-process on every instance (all jobs are claim-safe); bullmq needs REDIS_URL; off disables.
  JOBS_DRIVER: z.enum(["interval", "bullmq", "off"]).default("interval"),
  // Appointment engine
  HOLD_MINUTES: z.coerce.number().int().min(1).max(60).default(10), // how long a slot is held while the patient pays
  APPROVAL_WINDOW_HOURS: z.coerce.number().int().min(1).max(168).default(24), // how long a doctor has to answer a request
  CANCEL_FREE_HOURS: z.coerce.number().int().min(0).max(168).default(2), // patient cancellations later than this are flagged late
  MIN_LEAD_MINUTES: z.coerce.number().int().min(0).max(1440).default(30), // earliest bookable slot from now
  BOOKING_HORIZON_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  MAX_RESCHEDULES: z.coerce.number().int().min(0).max(10).default(2),
  MAX_PENDING_PAYMENT_HOLDS: z.coerce.number().int().min(1).max(20).default(3), // anti slot-hoarding
  // Online (video) consultations can be booked only when this is on. Off until the video session exists (Phase 8), so nobody pays for a service that cannot be delivered.
  ONLINE_CONSULTS_ENABLED: bool.default(false),
  // Public demo: sample data and shared sample accounts (see src/demo). Never allowed in production.
  DEMO_MODE: bool.default(false),
  MAX_PENDING_APPROVALS: z.coerce.number().int().min(1).max(50).default(5),
  // Video consultations (Phase 8). The room opens shortly before the visit and closes a grace period after it ends.
  VIDEO_PROVIDER: z.enum(["mock", "daily"]).default("mock"),
  DAILY_API_KEY: opt,
  DAILY_DOMAIN: opt,
  VIDEO_JOIN_EARLY_MINUTES: z.coerce.number().int().min(0).max(60).default(10),
  VIDEO_JOIN_GRACE_MINUTES: z.coerce.number().int().min(0).max(120).default(15),
  LOG_LEVEL: z.string().default("info"),
  SENTRY_DSN: opt,
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${msg}`);
  }
  const cfg = parsed.data;
  const problems: string[] = [];

  // A selected provider must be fully configured in every environment.
  if (cfg.SMS_PROVIDER === "msg91" && (!cfg.MSG91_AUTH_KEY || !cfg.MSG91_TEMPLATE_ID)) problems.push("SMS_PROVIDER=msg91 requires MSG91_AUTH_KEY and MSG91_TEMPLATE_ID");
  if (cfg.EMAIL_PROVIDER === "ses" && !cfg.SES_FROM_ADDRESS) problems.push("EMAIL_PROVIDER=ses requires SES_FROM_ADDRESS");
  if (cfg.STORAGE_PROVIDER === "s3" && !cfg.S3_BUCKET) problems.push("STORAGE_PROVIDER=s3 requires S3_BUCKET");
  if (cfg.PAYMENT_PROVIDER === "razorpay" && (!cfg.RAZORPAY_KEY_ID || !cfg.RAZORPAY_KEY_SECRET || !cfg.RAZORPAY_WEBHOOK_SECRET)) problems.push("PAYMENT_PROVIDER=razorpay requires RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET");
  if (cfg.RAZORPAY_WEBHOOK_SECRET && cfg.RAZORPAY_WEBHOOK_SECRET === cfg.RAZORPAY_KEY_SECRET) problems.push("RAZORPAY_WEBHOOK_SECRET must differ from RAZORPAY_KEY_SECRET");
  if (cfg.VIDEO_PROVIDER === "daily" && (!cfg.DAILY_API_KEY || !cfg.DAILY_DOMAIN)) problems.push("VIDEO_PROVIDER=daily requires DAILY_API_KEY and DAILY_DOMAIN");
  if (cfg.JOBS_DRIVER === "bullmq" && !cfg.REDIS_URL) problems.push("JOBS_DRIVER=bullmq requires REDIS_URL");
  if (cfg.MSG91_SMS_TEMPLATES) { try { const m = JSON.parse(cfg.MSG91_SMS_TEMPLATES); if (!m || typeof m !== "object" || Array.isArray(m) || Object.values(m).some((v) => typeof v !== "string" || !v)) throw new Error(); } catch { problems.push("MSG91_SMS_TEMPLATES must be a JSON object of template name to template id"); } }

  if (cfg.NODE_ENV === "production") {
    if (!cfg.COOKIE_SECURE) problems.push("COOKIE_SECURE must be true in production");
    if (cfg.SMS_PROVIDER === "console" || cfg.EMAIL_PROVIDER === "console") problems.push("Console OTP senders are not allowed in production");
    if (cfg.PAYMENT_PROVIDER === "mock") problems.push("The mock payment gateway is not allowed in production (set PAYMENT_PROVIDER=razorpay)");
    if (cfg.ONLINE_CONSULTS_ENABLED && cfg.VIDEO_PROVIDER === "mock") problems.push("ONLINE_CONSULTS_ENABLED needs a real video provider in production (set VIDEO_PROVIDER=daily): the mock provider holds no real call");
    if (cfg.JOBS_DRIVER === "off") problems.push("JOBS_DRIVER=off is not allowed in production: refunds, notifications and expiry depend on background jobs");
    if (cfg.SCANNER_PROVIDER === "mock") problems.push("The mock malware scanner is not allowed in production (set SCANNER_PROVIDER=clamav)");
    if (cfg.STORAGE_PROVIDER === "mock") problems.push("The mock storage provider is not allowed in production (set STORAGE_PROVIDER=s3)");
    if (cfg.RATE_LIMIT_ENABLED && !cfg.REDIS_URL) problems.push("REDIS_URL is required in production so rate limits are shared across instances");
    if (cfg.DEMO_MODE) problems.push("DEMO_MODE publishes shared sample accounts and is not allowed in production");
    if (!cfg.APP_BASE_URL.startsWith("https://")) problems.push("APP_BASE_URL must be https in production");
    if (cfg.CORS_ORIGINS.split(",").some((o) => !o.trim().startsWith("https://"))) problems.push("CORS_ORIGINS must be https origins in production");
  }
  if (problems.length) throw new Error(`Invalid environment configuration: ${problems.join("; ")}`);
  return cfg;
}

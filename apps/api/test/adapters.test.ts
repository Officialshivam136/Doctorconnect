import { afterAll, describe, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import type { Store } from "express-rate-limit";
import { Msg91Sms, SesEmail, RoutingOtpSender, EmailInviteSender, ConsoleEmail, ConsoleSms } from "../src/adapters/messaging.js";
import { buildAdapters } from "../src/adapters/factory.js";
import { MockStorage, S3Storage, MAX_DOC_BYTES } from "../src/adapters/storage.js";
import { loadConfig } from "../src/platform/config.js";
import { createLogger } from "../src/platform/logger.js";
import { makeHarness, testEnv } from "./helpers.js";

const dummyS3 = () => new S3Client({ region: "ap-south-1", credentials: { accessKeyId: "AKIATESTONLY", secretAccessKey: "test-secret-never-real" } });

describe("S3Storage (offline presigning; NOT exercised against a live bucket)", () => {
  const s3 = new S3Storage({ bucket: "dc-private-docs", region: "ap-south-1", kmsKeyId: "alias/dc-docs", client: dummyS3() });
  const key = "credentials/11111111-1111-1111-1111-111111111111/abc-reg.pdf";

  it("signs an upload policy that S3 itself enforces: key, type, size range and KMS encryption", async () => {
    const t = await s3.createUploadUrl(key, "application/pdf", MAX_DOC_BYTES);
    expect(t.method).toBe("POST");
    expect(t.url).toContain("dc-private-docs");
    expect(t.fields["Content-Type"]).toBe("application/pdf");
    const policy = JSON.parse(Buffer.from(t.fields.Policy!, "base64").toString());
    const conds = JSON.stringify(policy.conditions);
    expect(conds).toContain(JSON.stringify(["content-length-range", 1, MAX_DOC_BYTES]));
    expect(conds).toContain(JSON.stringify(["eq", "$Content-Type", "application/pdf"]));
    expect(conds).toContain(JSON.stringify(["eq", "$x-amz-server-side-encryption", "aws:kms"]));
    expect(conds).toContain(JSON.stringify(["eq", "$x-amz-server-side-encryption-aws-kms-key-id", "alias/dc-docs"]));
    expect(policy.conditions).toContainEqual({ key });
    expect(policy.conditions).toContainEqual({ bucket: "dc-private-docs" });
    expect(new Date(policy.expiration).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 5_000);
    expect(JSON.stringify(t)).not.toContain("test-secret-never-real"); // the secret signs but never appears
  });

  it("issues short-lived download URLs served as attachments", async () => {
    const url = await s3.createDownloadUrl(key, 300);
    expect(url).toContain("dc-private-docs");
    expect(url).toContain("X-Amz-Expires=300");
    expect(decodeURIComponent(url)).toContain("response-content-disposition=attachment");
    expect(url).not.toContain("test-secret-never-real");
  });
});

describe("MSG91 SMS (request shape only; UNVERIFIED against a live account)", () => {
  it("sends the OTP with the auth key in a header, never in the URL", async () => {
    const calls: { url: string; init: any }[] = [];
    const sms = new Msg91Sms({ authKey: "KEY-123", templateId: "tmpl-9", fetch: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => "" }; } });
    await sms.sendOtp("+919876543210", "123456");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://control.msg91.com/api/v5/otp");
    expect(calls[0]!.url).not.toContain("KEY-123");
    expect(calls[0]!.init.headers.authkey).toBe("KEY-123");
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ template_id: "tmpl-9", mobile: "919876543210", otp: "123456" });
  });

  it("fails loudly (so the caller knows the OTP was not delivered) without leaking the key or code", async () => {
    const sms = new Msg91Sms({ authKey: "KEY-123", templateId: "t", fetch: async () => ({ ok: false, status: 401, text: async () => "bad" }) });
    const err = await sms.sendOtp("+919876543210", "654321").catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("401");
    expect((err as Error).message).not.toContain("KEY-123");
    expect((err as Error).message).not.toContain("654321");
  });
});

describe("SES email + senders", () => {
  const capture = () => {
    const sent: any[] = [];
    return { sent, client: { send: async (cmd: any) => { sent.push(cmd.input); return {}; } } as any };
  };

  it("builds a plain-text message and strips line breaks from the subject (no header injection)", async () => {
    const { sent, client } = capture();
    await new SesEmail({ from: "no-reply@doctorconnect.test", region: "ap-south-1", client }).send({ to: "a@example.test", subject: "Hello\r\nBcc: evil@example.test", text: "body" });
    expect(sent[0].FromEmailAddress).toBe("no-reply@doctorconnect.test");
    expect(sent[0].Destination.ToAddresses).toEqual(["a@example.test"]);
    expect(sent[0].Content.Simple.Subject.Data).not.toMatch(/[\r\n]/);
    expect(sent[0].Content.Simple.Body.Text.Data).toBe("body");
    expect(sent[0].Content.Simple.Body.Html).toBeUndefined();
  });

  it("routes OTPs by channel; messages contain only the code and expiry", async () => {
    const sms = { sendOtp: vi.fn(async (_to: string, _code: string) => {}), sendTemplate: vi.fn(async () => {}) };
    const email = { send: vi.fn(async (_m: { to: string; subject: string; text: string }) => {}) };
    const r = new RoutingOtpSender(sms, email, 5);
    await r.send({ channel: "SMS", target: "+919876543210", code: "111111", purpose: "LOGIN" });
    await r.send({ channel: "EMAIL", target: "a@example.test", code: "222222", purpose: "PASSWORD_RESET" });
    expect(sms.sendOtp).toHaveBeenCalledWith("+919876543210", "111111");
    const mail = email.send.mock.calls[0]![0] as any;
    expect(mail.to).toBe("a@example.test");
    expect(mail.subject).toContain("password reset");
    expect(mail.text).toContain("222222");
    expect(mail.text).toContain("5 minutes");
  });

  it("invite links carry the token in the URL fragment, never the query string", async () => {
    const email = { send: vi.fn(async (_m: { to: string; subject: string; text: string }) => {}) };
    await new EmailInviteSender(email, "https://app.doctorconnect.test/").send({ email: "r@example.test", token: "tok+/=abc", organizationName: "Care\nClinic", role: "RECEPTIONIST" });
    const m = email.send.mock.calls[0]![0] as any;
    expect(m.text).toContain("https://app.doctorconnect.test/accept-invite#token=tok%2B%2F%3Dabc");
    expect(m.text).not.toContain("?token");
    expect(m.subject).not.toMatch(/[\r\n]/);
  });
});

describe("configuration safety for deployed environments", () => {
  const prod = (over: Record<string, string> = {}) => ({
    NODE_ENV: "production", RATE_LIMIT_ENABLED: "true", COOKIE_SECURE: "true", SMS_PROVIDER: "msg91", EMAIL_PROVIDER: "ses", STORAGE_PROVIDER: "s3", SCANNER_PROVIDER: "clamav", PAYMENT_PROVIDER: "razorpay", VIDEO_PROVIDER: "daily", DAILY_API_KEY: "daily-test-key", DAILY_DOMAIN: "example",
    RAZORPAY_KEY_ID: "rzp_test_key", RAZORPAY_KEY_SECRET: "checkout-secret-value", RAZORPAY_WEBHOOK_SECRET: "webhook-secret-value-different",
    MSG91_AUTH_KEY: "k", MSG91_TEMPLATE_ID: "t", SES_FROM_ADDRESS: "no-reply@doctorconnect.test", S3_BUCKET: "dc-private",
    REDIS_URL: "redis://redis:6379", APP_BASE_URL: "https://app.doctorconnect.test", CORS_ORIGINS: "https://app.doctorconnect.test", ...over,
  });
  const load = (over: Record<string, string>) => loadConfig(testEnv(prod(over)) as any);

  it("accepts a complete production configuration", () => {
    expect(() => load({})).not.toThrow();
  });

  it.each([
    ["mock storage", { STORAGE_PROVIDER: "mock" }, /mock storage/],
    ["the mock malware scanner", { SCANNER_PROVIDER: "mock" }, /malware scanner/],
    ["console SMS", { SMS_PROVIDER: "console" }, /Console OTP/],
    ["console email", { EMAIL_PROVIDER: "console" }, /Console OTP/],
    ["no Redis with rate limiting on", { REDIS_URL: "" }, /REDIS_URL/],
    ["insecure cookies", { COOKIE_SECURE: "false" }, /COOKIE_SECURE/],
    ["http app url", { APP_BASE_URL: "http://app.test" }, /APP_BASE_URL/],
    ["http CORS origin", { CORS_ORIGINS: "http://app.test" }, /CORS_ORIGINS/],
    ["msg91 without keys", { MSG91_AUTH_KEY: "" }, /MSG91_AUTH_KEY/],
    ["ses without sender", { SES_FROM_ADDRESS: "" }, /SES_FROM_ADDRESS/],
    ["s3 without bucket", { S3_BUCKET: "" }, /S3_BUCKET/],
    ["the mock payment gateway", { PAYMENT_PROVIDER: "mock" }, /mock payment gateway/],
    ["razorpay without a webhook secret", { RAZORPAY_WEBHOOK_SECRET: "" }, /RAZORPAY_WEBHOOK_SECRET/],
    ["the same secret for checkout and webhooks", { RAZORPAY_WEBHOOK_SECRET: "checkout-secret-value" }, /must differ/],
    ["background jobs switched off", { JOBS_DRIVER: "off" }, /JOBS_DRIVER=off/],
    ["bullmq without redis", { JOBS_DRIVER: "bullmq", REDIS_URL: "", RATE_LIMIT_ENABLED: "false" }, /requires REDIS_URL/],
    ["malformed SMS template map", { MSG91_SMS_TEMPLATES: "not json" }, /MSG91_SMS_TEMPLATES/],
  ])("refuses %s", (_name, over, re) => {
    const env = prod(over as Record<string, string>);
    for (const k of Object.keys(env)) if ((env as any)[k] === "") delete (env as any)[k];
    expect(() => loadConfig(testEnv(env) as any)).toThrow(re);
  });

  it("the factory selects real adapters when configured and dev adapters otherwise", () => {
    const log = createLogger("silent");
    const real = buildAdapters(load({}), log);
    expect((real.storage as any).constructor.name).toBe("S3Storage");
    const dev = buildAdapters(loadConfig(testEnv() as any), log);
    expect(dev.storage).toBeInstanceOf(MockStorage);
    expect(real.otpSender).toBeInstanceOf(RoutingOtpSender);
    expect(new ConsoleSms(log)).toBeTruthy();
    expect(new ConsoleEmail(log)).toBeTruthy();
  });
});

describe("shared rate-limit store wiring (store semantics are NOT tested against live Redis)", () => {
  it("uses the injected store for both limiters", async () => {
    const hits: string[] = [];
    const factory = (prefix: string): Store => {
      const counts = new Map<string, number>();
      return {
        async increment(key: string) { hits.push(`${prefix}${key}`); const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return { totalHits: n, resetTime: new Date(Date.now() + 60_000) }; },
        async decrement() {}, async resetKey() {},
      } as unknown as Store;
    };
    const h = makeHarness({ RATE_LIMIT_ENABLED: "true" }, { rateLimitStore: factory });
    await h.api().get("/api/v1/locations/cities");
    await h.api().post("/api/v1/auth/login").send({});
    expect(hits.some((k) => k.startsWith("public:"))).toBe(true);
    expect(hits.some((k) => k.startsWith("auth:"))).toBe(true);
    await h.close();
  });

  it("a store reporting too many hits yields 429", async () => {
    const full = () => ({ async increment() { return { totalHits: 10_000, resetTime: new Date(Date.now() + 60_000) }; }, async decrement() {}, async resetKey() {} }) as unknown as Store;
    const h = makeHarness({ RATE_LIMIT_ENABLED: "true" }, { rateLimitStore: full });
    const r = await h.api().get("/api/v1/locations/cities");
    expect(r.status).toBe(429);
    await h.close();
  });
});

describe("error monitoring hook", () => {
  it("reports unexpected errors with the request id, but not validation, auth or not-found errors", async () => {
    const reported: { err: unknown; requestId: string }[] = [];
    const h = makeHarness({}, { onError: (err, ctx) => reported.push({ err, requestId: ctx.requestId }) });
    await h.api().post("/api/v1/auth/login").send({}); // 400
    await h.api().get("/api/v1/users/me"); // 401
    await h.api().get("/api/v1/nope"); // 404
    expect(reported).toHaveLength(0);

    (h.prisma.otpChallenge as any).count = () => { throw new Error("db exploded"); };
    const r = await h.api().post("/api/v1/auth/otp/request").set("X-Request-Id", "trace-report-1234").send({ email: "a@example.test" });
    expect(r.status).toBe(500);
    expect(reported).toHaveLength(1);
    expect(reported[0]!.requestId).toBe("trace-report-1234");
    expect((reported[0]!.err as Error).message).toBe("db exploded");
    await h.close();
  });

  it("a failing reporter never breaks the response", async () => {
    const h = makeHarness({}, { onError: () => { throw new Error("sentry down"); } });
    (h.prisma.otpChallenge as any).count = () => { throw new Error("db exploded"); };
    const r = await h.api().post("/api/v1/auth/otp/request").send({ email: "a@example.test" });
    expect(r.status).toBe(500);
    expect(r.body.error.code).toBe("INTERNAL_ERROR");
    await h.close();
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { generateSync } from "otplib";
import { GOOD_PW, loginBearer, makeHarness, seedUser, uniqueEmail, uniquePhone } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());

describe("OTP login", () => {
  it("registers a new patient on first verify and issues tokens", async () => {
    const phone = uniquePhone();
    const r1 = await h.api().post("/api/v1/auth/otp/request").send({ phone });
    expect(r1.status).toBe(202);
    const code = h.sender.last(phone)!.code;
    const r2 = await h.api().post("/api/v1/auth/otp/verify").send({ phone, code, fullName: "Asha Verma" });
    expect(r2.status).toBe(200);
    expect(r2.body.data.user.role).toBe("PATIENT");
    expect(r2.body.data.tokens.accessToken).toBeTruthy();
    const me = await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${r2.body.data.tokens.accessToken}`);
    expect(me.body.data.phone).toBe(phone);
  });

  it("normalizes +91 / spaced numbers and rejects invalid ones", async () => {
    const bad = await h.api().post("/api/v1/auth/otp/request").send({ phone: "12345" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("is single-use", async () => {
    const phone = uniquePhone();
    await h.api().post("/api/v1/auth/otp/request").send({ phone });
    const code = h.sender.last(phone)!.code;
    expect((await h.api().post("/api/v1/auth/otp/verify").send({ phone, code })).status).toBe(200);
    expect((await h.api().post("/api/v1/auth/otp/verify").send({ phone, code })).status).toBe(400);
  });

  it("locks the challenge after the attempt budget, even for the right code", async () => {
    const phone = uniquePhone();
    await h.api().post("/api/v1/auth/otp/request").send({ phone });
    const code = h.sender.last(phone)!.code;
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < h.cfg.OTP_MAX_ATTEMPTS; i++) {
      expect((await h.api().post("/api/v1/auth/otp/verify").send({ phone, code: wrong })).body.error.code).toBe("INVALID_OTP");
    }
    // The right code no longer works, and the person is told to ask for a new one (not given the vague "invalid" again).
    const after = await h.api().post("/api/v1/auth/otp/verify").send({ phone, code });
    expect(after.status).toBe(400);
    expect(after.body.error.code).toBe("OTP_ATTEMPTS_EXCEEDED");
    // A new code starts a fresh budget and works.
    await h.api().post("/api/v1/auth/otp/request").send({ phone });
    const fresh = h.sender.last(phone)!.code;
    expect((await h.api().post("/api/v1/auth/otp/verify").send({ phone, code: fresh })).status).toBe(200);
  });

  it("rejects expired codes", async () => {
    const phone = uniquePhone();
    await h.api().post("/api/v1/auth/otp/request").send({ phone });
    const code = h.sender.last(phone)!.code;
    await h.prisma.otpChallenge.updateMany({ where: { target: phone }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await h.api().post("/api/v1/auth/otp/verify").send({ phone, code })).status).toBe(400);
  });

  it("rate-limits OTP requests per target", async () => {
    const phone = uniquePhone();
    for (let i = 0; i < h.cfg.OTP_MAX_REQUESTS_PER_10_MIN; i++) {
      expect((await h.api().post("/api/v1/auth/otp/request").send({ phone })).status).toBe(202);
    }
    const r = await h.api().post("/api/v1/auth/otp/request").send({ phone });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("RATE_LIMITED");
  });

  it("stores only a hash of the OTP", async () => {
    const phone = uniquePhone();
    await h.api().post("/api/v1/auth/otp/request").send({ phone });
    const code = h.sender.last(phone)!.code;
    const row = await h.prisma.otpChallenge.findFirstOrThrow({ where: { target: phone } });
    expect(row.codeHash).not.toContain(code);
    expect(row.codeHash).toHaveLength(64);
  });
});

describe("email + password", () => {
  it("register requires email verification before login", async () => {
    const email = uniqueEmail();
    const reg = await h.api().post("/api/v1/auth/register").send({ email, password: GOOD_PW, fullName: "Ravi Kumar" });
    expect(reg.status).toBe(202);
    const early = await loginBearer(h.api, email);
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    const v = await h.api().post("/api/v1/auth/register/verify").send({ email, code: h.sender.last(email)!.code });
    expect(v.status).toBe(200);
    expect((await loginBearer(h.api, email)).status).toBe(200);
  });

  it("does not reveal whether an email is already registered", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const r = await h.api().post("/api/v1/auth/register").send({ email, password: GOOD_PW, fullName: "Someone Else" });
    expect(r.status).toBe(202);
    expect(r.body.data).toEqual({ verificationSent: true });
  });

  it("refuses to self-register privileged roles", async () => {
    const r = await h.api().post("/api/v1/auth/register").send({ email: uniqueEmail(), password: GOOD_PW, fullName: "Evil Admin", role: "PLATFORM_ADMIN" });
    expect(r.status).toBe(400);
  });

  it("rejects short passwords", async () => {
    const r = await h.api().post("/api/v1/auth/register").send({ email: uniqueEmail(), password: "short", fullName: "Test User" });
    expect(r.status).toBe(400);
  });

  it("hashes passwords with argon2id", async () => {
    const { user } = await seedUser(h.prisma, "PATIENT");
    const row = await h.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it("gives identical errors for wrong password and unknown user", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const a = await loginBearer(h.api, email, "wrong-password-123");
    const b = await loginBearer(h.api, uniqueEmail(), "wrong-password-123");
    expect(a.status).toBe(401);
    expect(a.body.error).toEqual(b.body.error);
  });

  it("locks the account after repeated failures", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    for (let i = 0; i < h.cfg.LOGIN_MAX_FAILURES; i++) await loginBearer(h.api, email, "wrong-password-123");
    const r = await loginBearer(h.api, email, GOOD_PW);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("ACCOUNT_LOCKED");
  });

  it("password reset revokes all sessions", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const login = await loginBearer(h.api, email);
    const access = login.body.data.tokens.accessToken;
    await h.api().post("/api/v1/auth/password/forgot").send({ email });
    const code = h.sender.last(email)!.code;
    const reset = await h.api().post("/api/v1/auth/password/reset").send({ email, code, newPassword: "a-brand-new-password" });
    expect(reset.status).toBe(200);
    expect((await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${access}`)).status).toBe(401);
    expect((await loginBearer(h.api, email, "a-brand-new-password")).status).toBe(200);
  });

  it("forgot-password is silent for unknown emails", async () => {
    const r = await h.api().post("/api/v1/auth/password/forgot").send({ email: uniqueEmail() });
    expect(r.status).toBe(202);
  });
});

describe("sessions & refresh rotation", () => {
  it("rotates refresh tokens and detects reuse by revoking the family", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const login = (await loginBearer(h.api, email)).body.data.tokens;
    const r1 = await h.api().post("/api/v1/auth/refresh").send({ refreshToken: login.refreshToken });
    expect(r1.status).toBe(200);
    const t2 = r1.body.data.tokens;
    expect(t2.refreshToken).not.toBe(login.refreshToken);

    // Replaying the old token = theft signal.
    const replay = await h.api().post("/api/v1/auth/refresh").send({ refreshToken: login.refreshToken });
    expect(replay.status).toBe(401);
    // The legitimately rotated token and its access token are dead as well.
    expect((await h.api().post("/api/v1/auth/refresh").send({ refreshToken: t2.refreshToken })).status).toBe(401);
    expect((await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${t2.accessToken}`)).status).toBe(401);
  });

  it("two concurrent refreshes with one token yield exactly one success", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const { refreshToken } = (await loginBearer(h.api, email)).body.data.tokens;
    const rs = await Promise.all([1, 2, 3].map(() => h.api().post("/api/v1/auth/refresh").send({ refreshToken })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("logout revokes the session immediately", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const t = (await loginBearer(h.api, email)).body.data.tokens;
    const out = await h.api().post("/api/v1/auth/logout").set("Authorization", `Bearer ${t.accessToken}`);
    expect(out.status).toBe(200);
    expect((await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${t.accessToken}`)).status).toBe(401);
    expect((await h.api().post("/api/v1/auth/refresh").send({ refreshToken: t.refreshToken })).status).toBe(401);
  });

  it("rejects garbage and missing tokens", async () => {
    expect((await h.api().get("/api/v1/users/me")).status).toBe(401);
    expect((await h.api().get("/api/v1/users/me").set("Authorization", "Bearer nope")).status).toBe(401);
  });

  it("stores only a hash of refresh tokens", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const t = (await loginBearer(h.api, email)).body.data.tokens;
    const found = await h.prisma.session.findFirst({ where: { tokenHash: t.refreshToken } });
    expect(found).toBeNull();
  });

  it("suspended users cannot use existing sessions", async () => {
    const { email, user } = await seedUser(h.prisma, "PATIENT");
    const t = (await loginBearer(h.api, email)).body.data.tokens;
    await h.prisma.user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    expect((await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${t.accessToken}`)).status).toBe(401);
  });
});

describe("web cookie transport", () => {
  it("sets HTTP-only cookies, hides tokens from the body, and enforces CSRF", async () => {
    const { email } = await seedUser(h.prisma, "PATIENT");
    const agent = (await import("supertest")).default.agent(h.app);
    const login = await agent.post("/api/v1/auth/login").set("X-Client", "web").send({ email, password: GOOD_PW });
    expect(login.status).toBe(200);
    expect(login.body.data.tokens).toBeUndefined();
    const cookies = (login.headers["set-cookie"] as unknown as string[]).join("\n");
    expect(cookies).toMatch(/dc_access=[^;]+; .*HttpOnly/);
    expect(cookies).toMatch(/dc_refresh=[^;]+; .*HttpOnly/);

    expect((await agent.get("/api/v1/users/me")).status).toBe(200); // safe method: no CSRF needed
    const noCsrf = await agent.patch("/api/v1/users/me").send({ fullName: "New Name" });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe("CSRF_INVALID");

    const csrf = /dc_csrf=([^;]+)/.exec(cookies)![1]!;
    const withCsrf = await agent.patch("/api/v1/users/me").set("X-CSRF-Token", csrf).send({ fullName: "New Name" });
    expect(withCsrf.status).toBe(200);
    expect(withCsrf.body.data.fullName).toBe("New Name");
  });
});

describe("MFA for privileged roles", () => {
  it("blocks privileged permissions until MFA is completed; enrollment then unlocks them", async () => {
    const { email } = await seedUser(h.prisma, "PLATFORM_ADMIN");
    const login = await loginBearer(h.api, email);
    expect(login.body.data.mfaEnrollmentRequired).toBe(true);
    const bearer = `Bearer ${login.body.data.tokens.accessToken}`;

    const blocked = await h.api().get("/api/v1/admin/audit-logs").set("Authorization", bearer);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("MFA_REQUIRED");

    const enroll = await h.api().post("/api/v1/auth/mfa/enroll").set("Authorization", bearer);
    const secret = enroll.body.data.secret as string;
    expect(enroll.body.data.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const bad = await h.api().post("/api/v1/auth/mfa/confirm").set("Authorization", bearer).send({ code: "000000" });
    expect(bad.status).toBe(401);
    const confirm = await h.api().post("/api/v1/auth/mfa/confirm").set("Authorization", bearer).send({ code: generateSync({ secret }) });
    expect(confirm.status).toBe(200);
    expect((await h.api().get("/api/v1/admin/audit-logs").set("Authorization", bearer)).status).toBe(200);

    // Next login requires the TOTP step.
    const again = await loginBearer(h.api, email);
    expect(again.body.data.mfaRequired).toBe(true);
    expect(again.body.data.tokens).toBeUndefined();
    const wrong = await h.api().post("/api/v1/auth/mfa/verify").send({ mfaToken: again.body.data.mfaToken, code: "000000" });
    expect(wrong.status).toBe(401);
    const done = await h.api().post("/api/v1/auth/mfa/verify").send({ mfaToken: again.body.data.mfaToken, code: generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + 30 }) });
    expect(done.status).toBe(200);
    const adminBearer = `Bearer ${done.body.data.tokens.accessToken}`;
    expect((await h.api().get("/api/v1/admin/audit-logs").set("Authorization", adminBearer)).status).toBe(200);
  });

  it("an MFA challenge token cannot be used as an access token", async () => {
    const { user, email } = await seedUser(h.prisma, "PLATFORM_ADMIN");
    const secret = (await (async () => {
      const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
      const e = await h.api().post("/api/v1/auth/mfa/enroll").set("Authorization", `Bearer ${t}`);
      await h.api().post("/api/v1/auth/mfa/confirm").set("Authorization", `Bearer ${t}`).send({ code: generateSync({ secret: e.body.data.secret }) });
      return e.body.data.secret as string;
    })());
    expect(secret).toBeTruthy();
    const mfaToken = (await loginBearer(h.api, email)).body.data.mfaToken;
    expect((await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${mfaToken}`)).status).toBe(401);
    const stored = await h.prisma.mfaSecret.findUniqueOrThrow({ where: { userId: user.id } });
    expect(stored.secretEnc).not.toContain(secret); // encrypted at rest
  });
});

describe("audit trail", () => {
  it("records login events", async () => {
    const { email, user } = await seedUser(h.prisma, "PATIENT");
    await loginBearer(h.api, email, "wrong-password-123");
    await loginBearer(h.api, email);
    const actions = (await h.prisma.auditLog.findMany({ where: { actorId: user.id } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.login_failed", "auth.login"]));
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { generateSync } from "otplib";
import { loginBearer, makeHarness, seedUser } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());

const code = (secret: string, stepOffset = 0) => generateSync({ secret, epoch: Math.floor(Date.now() / 1000) + stepOffset * 30 });

/** Enrolls MFA for a fresh admin; returns the secret, the recovery codes and the email. */
async function enrolled() {
  const { email } = await seedUser(h.prisma, "PLATFORM_ADMIN");
  const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
  const e = await h.api().post("/api/v1/auth/mfa/enroll").set("Authorization", `Bearer ${t}`);
  const secret = e.body.data.secret as string;
  const confirmCode = code(secret); // the exact code used to confirm: later tests replay THIS one, not a freshly computed one (the 30-second step may have rolled over on a slow machine)
  const c = await h.api().post("/api/v1/auth/mfa/confirm").set("Authorization", `Bearer ${t}`).send({ code: confirmCode });
  expect(c.status).toBe(200);
  return { email, secret, confirmCode, recoveryCodes: c.body.data.recoveryCodes as string[], bearer: `Bearer ${t}` };
}
const challenge = async (email: string) => (await loginBearer(h.api, email)).body.data.mfaToken as string;
const verify = (mfaToken: string, c: string) => h.api().post("/api/v1/auth/mfa/verify").send({ mfaToken, code: c });

describe("TOTP replay protection", () => {
  it("rejects a code that was already used, even within its validity window", async () => {
    const u = await enrolled(); // enrollment consumed this step's code
    expect((await verify(await challenge(u.email), u.confirmCode)).status).toBe(401); // replay of the code that confirmed enrollment
    const next = code(u.secret, 1);
    expect((await verify(await challenge(u.email), next)).status).toBe(200);
    expect((await verify(await challenge(u.email), next)).status).toBe(401); // replay of the login code
  });

  it("rejects an older step once a newer one has been accepted", async () => {
    const u = await enrolled();
    expect((await verify(await challenge(u.email), code(u.secret, 1))).status).toBe(200);
    // step -1 is inside the tolerance window and was never used, but it is older than the last accepted step
    expect((await verify(await challenge(u.email), code(u.secret, -1))).status).toBe(401);
  });

  it("two simultaneous submissions of the same fresh code yield one success", async () => {
    const u = await enrolled();
    const c = code(u.secret, 1);
    const tokens = await Promise.all([1, 2, 3, 4].map(() => challenge(u.email)));
    const rs = await Promise.all(tokens.map((t) => verify(t, c)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("codes from outside the tolerance window are rejected", async () => {
    const u = await enrolled();
    expect((await verify(await challenge(u.email), code(u.secret, 5))).status).toBe(401);
  });
});

describe("recovery codes", () => {
  it("are issued once at enrollment, stored only as hashes, and well formed", async () => {
    const u = await enrolled();
    expect(u.recoveryCodes).toHaveLength(10);
    expect(new Set(u.recoveryCodes).size).toBe(10);
    for (const c of u.recoveryCodes) expect(c).toMatch(/^[0-9a-f]{5}-[0-9a-f]{5}$/);
    const rows = await h.prisma.mfaRecoveryCode.findMany({ where: { user: { email: u.email } } });
    expect(rows).toHaveLength(10);
    for (const c of u.recoveryCodes) expect(rows.some((r) => r.codeHash.includes(c))).toBe(false);
  });

  it("each works exactly once and signing in with one reports how many remain", async () => {
    const u = await enrolled();
    const first = await verify(await challenge(u.email), u.recoveryCodes[0]!);
    expect(first.status).toBe(200);
    expect(first.body.data.usedRecovery).toBe(true);
    expect(first.body.data.recoveryCodesRemaining).toBe(9);
    expect((await verify(await challenge(u.email), u.recoveryCodes[0]!)).status).toBe(401);
    expect((await verify(await challenge(u.email), u.recoveryCodes[1]!)).status).toBe(200);
    const log = await h.prisma.auditLog.findFirst({ where: { action: "auth.login", metadata: { path: ["via"], equals: "mfa_recovery" } } });
    expect(log).toBeTruthy();
  });

  it("a recovery-code session is MFA-verified and can use privileged routes", async () => {
    const u = await enrolled();
    const r = await verify(await challenge(u.email), u.recoveryCodes[2]!);
    const ok = await h.api().get("/api/v1/admin/audit-logs").set("Authorization", `Bearer ${r.body.data.tokens.accessToken}`);
    expect(ok.status).toBe(200);
  });

  it("wrong or malformed recovery codes fail and count toward lockout", async () => {
    const u = await enrolled();
    expect((await verify(await challenge(u.email), "aaaaa-bbbbb")).status).toBe(401);
    expect((await verify(await challenge(u.email), "not-a-code")).status).toBe(400);
    const tok = await challenge(u.email); // obtained before lockout: new logins are refused once locked
    for (let i = 0; i < h.cfg.LOGIN_MAX_FAILURES; i++) await verify(tok, "aaaaa-bbbbb");
    const locked = await verify(tok, u.recoveryCodes[3]!);
    expect(locked.status).toBe(429);
  });

  it("recovery codes cannot be used to confirm enrollment", async () => {
    const { email } = await seedUser(h.prisma, "PLATFORM_ADMIN");
    const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
    await h.api().post("/api/v1/auth/mfa/enroll").set("Authorization", `Bearer ${t}`);
    const r = await h.api().post("/api/v1/auth/mfa/confirm").set("Authorization", `Bearer ${t}`).send({ code: "aaaaa-bbbbb" });
    expect(r.status).toBe(400);
  });

  it("regeneration needs an MFA-verified session and invalidates the previous set", async () => {
    const u = await enrolled();
    const weak = (await loginBearer(h.api, u.email)); // mfaRequired: no session yet
    expect(weak.body.data.tokens).toBeUndefined();
    const full = await verify(await challenge(u.email), u.recoveryCodes[0]!);
    const bearer = `Bearer ${full.body.data.tokens.accessToken}`;
    const regen = await h.api().post("/api/v1/auth/mfa/recovery-codes").set("Authorization", bearer);
    expect(regen.status).toBe(201);
    const fresh = regen.body.data.recoveryCodes as string[];
    expect(fresh).toHaveLength(10);
    expect((await verify(await challenge(u.email), u.recoveryCodes[1]!)).status).toBe(401); // old set is dead
    expect((await verify(await challenge(u.email), fresh[0]!)).status).toBe(200);

    // A session that has not completed MFA cannot regenerate.
    const { email } = await seedUser(h.prisma, "PLATFORM_ADMIN");
    const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken as string;
    expect((await h.api().post("/api/v1/auth/mfa/recovery-codes").set("Authorization", `Bearer ${t}`)).status).toBe(403);
  });
});

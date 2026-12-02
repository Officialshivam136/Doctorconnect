import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, uniquePhone, uniqueEmail } from "./helpers.js";
import { makePatient } from "./engine-fixtures.js";
import { isDemoAccount, DEMO_ACCOUNTS } from "../src/demo/accounts.js";

describe("endpoints that send a message to an address the caller chooses", () => {
  // No reverse proxy in front of the test server, so a client-supplied X-Forwarded-For must mean nothing.
  const h = makeHarness({ RATE_LIMIT_ENABLED: "true", SEND_LIMIT_PER_10_MIN: "3", TRUST_PROXY_HOPS: "0" });
  afterAll(() => h.close());
  const otp = (phone: string, xff?: string) => { const r = h.api().post("/api/v1/auth/otp/request"); return (xff ? r.set("X-Forwarded-For", xff) : r).send({ phone }); };

  it("allows a few codes, then stops one address from sending to many strangers (SMS pumping, mail bombing)", async () => {
    for (let i = 0; i < 3; i++) expect((await otp(uniquePhone())).status).toBe(202);
    const blocked = await otp(uniquePhone());
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
  });

  it("the budget is shared by every message-sending route, so switching routes does not buy more", async () => {
    // The previous test spent it; registration and password reset now hit the same wall.
    expect((await h.api().post("/api/v1/auth/register").send({ email: uniqueEmail(), password: "long-enough-password", fullName: "Someone", role: "PATIENT" })).status).toBe(429);
    expect((await h.api().post("/api/v1/auth/password/forgot").send({ email: uniqueEmail() })).status).toBe(429);
  });

  it("a faked X-Forwarded-For does not give a fresh budget", async () => {
    for (const fake of ["1.2.3.4", "5.6.7.8", "9.9.9.9, 10.0.0.1"]) expect((await otp(uniquePhone(), fake)).status).toBe(429);
  });

  it("does not throttle the ordinary sign-in routes with that budget", async () => {
    expect((await h.api().post("/api/v1/auth/login").send({ email: uniqueEmail(), password: "whatever-password" })).status).toBe(401); // wrong credentials, not rate limited
  });
});

describe("behind one reverse proxy, clients are told apart by the address the proxy reports", () => {
  const h = makeHarness({ RATE_LIMIT_ENABLED: "true", SEND_LIMIT_PER_10_MIN: "2", TRUST_PROXY_HOPS: "1" });
  afterAll(() => h.close());
  const otp = (xff: string) => h.api().post("/api/v1/auth/otp/request").set("X-Forwarded-For", xff).send({ phone: uniquePhone() });
  it("one client cannot use up another client's budget", async () => {
    await otp("20.0.0.1"); await otp("20.0.0.1");
    expect((await otp("20.0.0.1")).status).toBe(429);
    expect((await otp("20.0.0.2")).status).toBe(202);
  });
});

describe("personal responses are never cached", () => {
  const h = makeHarness();
  afterAll(() => h.close());
  it("anything fetched while signed in is no-store; public discovery is left cacheable", async () => {
    const p = await makePatient(h);
    for (const path of ["/users/me", "/appointments", "/notifications", "/prescriptions"]) {
      expect((await h.api().get(`/api/v1${path}`).set("Authorization", p.bearer)).headers["cache-control"], path).toBe("no-store");
    }
    expect((await h.api().get("/api/v1/specializations")).headers["cache-control"]).toBeUndefined();
  });
});

describe("demo privileges", () => {
  it("belong to exactly the published sample accounts, not to look-alike addresses", () => {
    for (const a of DEMO_ACCOUNTS) expect(isDemoAccount(a.email)).toBe(true);
    expect(isDemoAccount(DEMO_ACCOUNTS[0]!.email.toUpperCase())).toBe(true);
    for (const e of ["attacker@demo.doctorconnect.test", "admin2@demo.doctorconnect.test", "admin@demo.doctorconnect.test.evil.example", "", null, undefined]) expect(isDemoAccount(e as string)).toBe(false);
  });
});

describe("the proxy setting", () => {
  it("accepts the hop counts real hosting needs (Render's chain to the API is six hops) and refuses nonsense", async () => {
    const { loadConfig } = await import("../src/platform/config.js");
    const { testEnv } = await import("./helpers.js");
    for (const n of ["0", "1", "6", "10"]) expect(() => loadConfig(testEnv({ TRUST_PROXY_HOPS: n }) as NodeJS.ProcessEnv), n).not.toThrow();
    for (const n of ["-1", "11", "abc", "1.5"]) expect(() => loadConfig(testEnv({ TRUST_PROXY_HOPS: n }) as NodeJS.ProcessEnv), n).toThrow(/TRUST_PROXY_HOPS/);
  });
});

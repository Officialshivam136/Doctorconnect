import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Role } from "@prisma/client";
import { ENDPOINTS } from "../src/openapi/spec.js";
import { can, type Permission } from "../src/platform/rbac.js";
import { makeHarness, seedUser } from "./helpers.js";
import { mint } from "./engine-fixtures.js";

/**
 * A sweep over EVERY documented endpoint (the OpenAPI test guarantees the document and the real routes agree), so a new route
 * that forgets authentication or its permission check fails here instead of shipping.
 */
const h = makeHarness();
afterAll(() => h.close());

const ROLES: Role[] = ["PATIENT", "DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN", "RECEPTIONIST", "SUPPORT_AGENT", "PLATFORM_ADMIN"];
const tokens = {} as Record<Role, string>;
beforeAll(async () => { for (const r of ROLES) tokens[r] = await mint(h, (await seedUser(h.prisma, r)).user.id, r); }, 120_000);

/** The ONLY endpoints that may be reached without signing in. Adding a public route means adding it here on purpose. */
const PUBLIC_ALLOWED = new Set([
  "POST /auth/otp/request", "POST /auth/otp/verify", "POST /auth/register", "POST /auth/register/verify", "POST /auth/login", "POST /auth/refresh",
  "POST /auth/password/forgot", "POST /auth/password/reset", "POST /auth/mfa/verify",
  "GET /specializations", "GET /doctors", "GET /doctors/{id}", "GET /clinics/{id}", "GET /locations/cities", "GET /locations/localities",
  "GET /availability/doctors/{doctorId}/slots", "POST /webhooks/razorpay", "POST /organizations/invites/accept-new", "GET /openapi.json", "GET /meta",
]);

const fill = (path: string) => path.replace(/\{\w+\}/g, () => randomUUID());
const call = (method: string, path: string, bearer: string | undefined, body?: unknown, extra: Record<string, string> = {}) => {
  let r = (h.api() as any)[method](`/api/v1${fill(path)}`) as import("supertest").Test;
  if (bearer) r = r.set("Authorization", bearer);
  r = r.set("Idempotency-Key", randomUUID());
  for (const [k, v] of Object.entries(extra)) r = r.set(k, v);
  return body === undefined || method === "get" || method === "delete" ? r : r.send(body as object);
};
const key = (e: { method: string; path: string }) => `${e.method.toUpperCase()} ${e.path}`;
const protectedEndpoints = ENDPOINTS.filter((e) => e.access !== "public");

describe("who may reach what", () => {
  it("the set of public endpoints is exactly the reviewed list", () => {
    const actual = ENDPOINTS.filter((e) => e.access === "public").map(key).sort();
    expect(actual).toEqual([...PUBLIC_ALLOWED].sort());
  });

  it.each(protectedEndpoints.map((e) => [key(e), e] as const))("%s refuses a caller who is not signed in (401)", async (_k, e) => {
    const r = await call(e.method, e.path, undefined, {});
    expect(r.status, `${key(e)} answered ${r.status}: ${JSON.stringify(r.body).slice(0, 120)}`).toBe(401);
  });

  it("every endpoint that needs a permission refuses each role that lacks it (403), before reading the request", async () => {
    const failures: string[] = [];
    for (const e of protectedEndpoints.filter((x) => x.access !== "session")) {
      for (const role of ROLES.filter((r) => !can(r, e.access as Permission))) {
        const r = await call(e.method, e.path, tokens[role], {});
        if (r.status !== 403) failures.push(`${key(e)} as ${role}: ${r.status}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("a token that is garbage, expired, signed with another key, or has the wrong algorithm is refused", async () => {
    const jwt = (await import("jsonwebtoken")).default;
    const { user } = await seedUser(h.prisma, "PATIENT");
    const session = await h.prisma.session.create({ data: { userId: user.id, familyId: randomUUID(), tokenHash: randomUUID(), mfaVerified: false, expiresAt: new Date(Date.now() + 86_400_000) } });
    const claims = { role: "PLATFORM_ADMIN", sid: session.id, mfa: true };
    const forged = [
      "Bearer not-a-token", "Bearer ", "Basic abc",
      `Bearer ${jwt.sign(claims, "some-other-secret-some-other-secret-1234", { subject: user.id, issuer: "doctorconnect", expiresIn: 900 })}`, // wrong key
      `Bearer ${jwt.sign(claims, h.cfg.JWT_ACCESS_SECRET, { subject: user.id, issuer: "doctorconnect", expiresIn: -10 })}`, // expired
      `Bearer ${jwt.sign(claims, h.cfg.JWT_ACCESS_SECRET, { subject: user.id, issuer: "someone-else", expiresIn: 900 })}`, // wrong issuer
      `Bearer ${jwt.sign(claims, h.cfg.JWT_ACCESS_SECRET, { subject: user.id, issuer: "doctorconnect", expiresIn: 900, algorithm: "HS512" })}`, // not the pinned algorithm
      `Bearer ${Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url")}.${Buffer.from(JSON.stringify({ ...claims, sub: user.id, iss: "doctorconnect" })).toString("base64url")}.`, // alg=none
    ];
    for (const auth of forged) expect((await h.api().get("/api/v1/users/me").set("Authorization", auth)).status, auth.slice(0, 40)).toBe(401);
  });

  it("the role inside a token is not trusted: a patient's session cannot be upgraded by editing the claim", async () => {
    const jwt = (await import("jsonwebtoken")).default;
    const { user } = await seedUser(h.prisma, "PATIENT");
    const session = await h.prisma.session.create({ data: { userId: user.id, familyId: randomUUID(), tokenHash: randomUUID(), mfaVerified: true, expiresAt: new Date(Date.now() + 86_400_000) } });
    // Even a validly signed token that CLAIMS to be an admin is treated as what the database says the user is.
    const lie = jwt.sign({ role: "PLATFORM_ADMIN", sid: session.id, mfa: true }, h.cfg.JWT_ACCESS_SECRET, { subject: user.id, issuer: "doctorconnect", expiresIn: 900 });
    expect((await h.api().get("/api/v1/admin/overview").set("Authorization", `Bearer ${lie}`)).status).toBe(403);
  });
});

describe("hostile input never produces a server error", () => {
  const BODIES: unknown[] = [
    {}, [], "just a string", { id: null }, { __proto__: { admin: true } }, JSON.parse('{"__proto__":{"role":"PLATFORM_ADMIN"}}'),
    { email: { $ne: null }, password: { $ne: null } }, { startsAt: "not-a-date", doctorId: "x", reason: "x".repeat(200_000) },
    { rating: "5; DROP TABLE" }, { q: "'; DROP TABLE \"User\"; --" }, { code: 123456 }, { page: -1, pageSize: 1e9 },
  ];
  const STRESS_ROLES: Role[] = ["PATIENT", "DOCTOR", "PLATFORM_ADMIN"];

  it("every endpoint, as several roles, answers garbage with 4xx, never 5xx", async () => {
    const failures: string[] = [];
    for (const e of ENDPOINTS.filter((x) => x.path !== "/openapi.json" && x.path !== "/meta")) {
      for (const role of e.access === "public" ? [undefined] : STRESS_ROLES) {
        for (const body of BODIES) {
          const r = e.method === "get" || e.method === "delete"
            ? await call(e.method, e.path + "?q=%27%3B--&page=-1&pageSize=99999999&date=zzz&lat=x&lng=y&radiusKm=1e9&status=%00", role && tokens[role])
            : await call(e.method, e.path, role && tokens[role], body);
          if (r.status >= 500) failures.push(`${key(e)} as ${role ?? "anonymous"} with ${JSON.stringify(body).slice(0, 50)}: ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
        }
      }
    }
    expect([...new Set(failures)]).toEqual([]);
  }, 600_000);

  it("error responses never leak internals (stack traces, SQL, file paths, secrets)", async () => {
    const leaks: string[] = [];
    for (const e of ENDPOINTS.filter((x) => x.path !== "/openapi.json")) {
      const r = await call(e.method, e.path, e.access === "public" ? undefined : tokens.PATIENT, { x: "y".repeat(10) });
      const text = JSON.stringify(r.body);
      if (/\bat \S+ \(|node_modules|\.ts:\d+|prisma|SELECT |INSERT |password_?hash|secret/i.test(text) && r.status >= 400) leaks.push(`${key(e)}: ${text.slice(0, 100)}`);
    }
    expect(leaks).toEqual([]);
  });
});

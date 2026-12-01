import { afterAll, describe, expect, it } from "vitest";
import { Role } from "@prisma/client";
import { MFA_REQUIRED_ROLES, PERMISSIONS, can } from "../src/platform/rbac.js";
import { loginBearer, makeHarness, seedUser } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());

describe("permission matrix (unit)", () => {
  it("receptionists and support agents never get medical record permissions", () => {
    for (const role of ["RECEPTIONIST", "SUPPORT_AGENT"] as Role[]) {
      expect(can(role, "medical_record:read:own")).toBe(false);
      expect(can(role, "medical_record:read:consented")).toBe(false);
    }
  });

  it("only doctors may read consented records; patients only their own", () => {
    expect(can("DOCTOR", "medical_record:read:consented")).toBe(true);
    expect(can("PATIENT", "medical_record:read:own")).toBe(true);
    expect(can("PATIENT", "medical_record:read:consented")).toBe(false);
    expect(can("PLATFORM_ADMIN", "medical_record:read:consented")).toBe(false);
  });

  it("patients and doctors have no administrative permissions", () => {
    const admin = ["provider:verify", "user:read:any", "user:manage:any", "payment:refund", "audit:read", "settings:manage"] as const;
    for (const p of admin) {
      expect(can("PATIENT", p)).toBe(false);
      expect(can("DOCTOR", p)).toBe(false);
    }
  });

  it("org admins cannot verify providers or issue refunds", () => {
    for (const role of ["CLINIC_ADMIN", "HOSPITAL_ADMIN"] as Role[]) {
      expect(can(role, "provider:verify")).toBe(false);
      expect(can(role, "payment:refund")).toBe(false);
      expect(can(role, "org:manage")).toBe(true);
    }
  });

  it("every permission is granted to at least one role and every privileged role requires MFA", () => {
    for (const p of PERMISSIONS) expect(Object.values(Role).some((r) => can(r, p))).toBe(true);
    for (const r of ["PLATFORM_ADMIN", "SUPPORT_AGENT", "CLINIC_ADMIN", "HOSPITAL_ADMIN"] as Role[]) {
      expect(MFA_REQUIRED_ROLES.has(r)).toBe(true);
    }
    expect(MFA_REQUIRED_ROLES.has("PATIENT")).toBe(false);
  });
});

describe("authorization middleware (HTTP)", () => {
  it.each(["PATIENT", "DOCTOR", "RECEPTIONIST"] as Role[])("%s cannot read audit logs", async (role) => {
    const { email } = await seedUser(h.prisma, role);
    const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken;
    const r = await h.api().get("/api/v1/admin/audit-logs").set("Authorization", `Bearer ${t}`);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("FORBIDDEN");
  });

  it("unauthenticated requests get 401, not 403", async () => {
    expect((await h.api().get("/api/v1/admin/audit-logs")).status).toBe(401);
  });

  it("support agent without MFA is blocked from privileged routes", async () => {
    const { email } = await seedUser(h.prisma, "SUPPORT_AGENT");
    const t = (await loginBearer(h.api, email)).body.data.tokens.accessToken;
    const r = await h.api().get("/api/v1/users/me").set("Authorization", `Bearer ${t}`);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("MFA_REQUIRED");
  });
});

describe("HTTP envelope", () => {
  it("returns a consistent error shape with a request id and echoes X-Request-Id", async () => {
    const r = await h.api().post("/api/v1/auth/login").set("X-Request-Id", "trace-abc-12345").send({});
    expect(r.status).toBe(400);
    expect(r.headers["x-request-id"]).toBe("trace-abc-12345");
    expect(r.body.error.code).toBe("VALIDATION_ERROR");
    expect(r.body.meta.requestId).toBe("trace-abc-12345");
  });

  it("returns 404 in the standard envelope and malformed JSON as 400", async () => {
    const nf = await h.api().get("/api/v1/nope");
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe("NOT_FOUND");
    const bad = await h.api().post("/api/v1/auth/login").set("Content-Type", "application/json").send("{oops");
    expect(bad.status).toBe(400);
  });

  it("never leaks internals on unexpected errors", async () => {
    const harness = makeHarness();
    await harness.prisma.$disconnect();
    harness.prisma.otpChallenge.count = (() => { throw new Error("SECRET connection string postgres://dc:dc@host"); }) as any;
    const r = await harness.api().post("/api/v1/auth/otp/request").send({ email: "a@example.test" });
    expect(r.status).toBe(500);
    expect(r.body.error).toEqual({ code: "INTERNAL_ERROR", message: "Something went wrong" });
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
  });

  it("sets secure headers and hides the framework", async () => {
    const r = await h.api().get("/healthz");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-powered-by"]).toBeUndefined();
  });
});

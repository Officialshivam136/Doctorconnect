import { afterAll, describe, expect, it } from "vitest";
import { makeHarness, uniqueEmail, GOOD_PW } from "./helpers.js";

const h = makeHarness();
afterAll(() => h.close());
const post = (path: string, body: object) => h.api().post(`/api/v1${path}`).send(body);
const reg = (email: string, password: string, fullName = "Someone", role = "DOCTOR") => post("/auth/register", { email, password, fullName, role });

describe("account pre-hijacking", () => {
  it("someone who claims an email address first cannot keep the password when the real owner registers it", async () => {
    const email = uniqueEmail();
    // An attacker registers the victim's address with a password only the attacker knows. They cannot read the victim's mailbox,
    // so the account stays unverified...
    expect((await reg(email, "attacker-knows-this-pw", "Attacker", "DOCTOR")).status).toBe(202);
    h.sender.messages.length = 0;
    // ...then the real owner registers the same address with their own password, and verifies it with the code they receive.
    expect((await reg(email, "victim-chose-this-pw-1", "Real Owner", "PATIENT")).status).toBe(202);
    const code = h.sender.last(email)!.code;
    const verified = await post("/auth/register/verify", { email, code });
    expect(verified.status).toBe(200);
    expect(verified.body.data.tokens.accessToken ?? verified.body.data.user).toBeTruthy();
    expect(verified.body.data.user).toMatchObject({ fullName: "Real Owner", role: "PATIENT" }); // the owner's details, not the attacker's

    // The attacker's password must not work. The owner's must.
    expect((await post("/auth/login", { email, password: "attacker-knows-this-pw" })).status).toBe(401);
    expect((await post("/auth/login", { email, password: "victim-chose-this-pw-1" })).status).toBe(200);
  });

  it("an unverified account cannot sign in at all, whoever registered it", async () => {
    const email = uniqueEmail();
    await reg(email, "some-long-password-1");
    const r = await post("/auth/login", { email, password: "some-long-password-1" });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe("EMAIL_NOT_VERIFIED");
  });

  it("a verified account cannot be taken over by registering its address again", async () => {
    const email = uniqueEmail();
    await reg(email, GOOD_PW);
    await post("/auth/register/verify", { email, code: h.sender.last(email)!.code });
    h.sender.messages.length = 0;
    expect((await reg(email, "attacker-new-password-1", "Attacker")).status).toBe(202); // same answer: no enumeration
    expect(h.sender.last(email)).toBeUndefined(); // and nothing is sent
    expect((await post("/auth/login", { email, password: "attacker-new-password-1" })).status).toBe(401);
    expect((await post("/auth/login", { email, password: GOOD_PW })).status).toBe(200);
  });
});

describe("privilege escalation by adding fields the caller should not control (mass assignment)", () => {
  it("a user cannot make themselves an admin, active, or someone else through their own profile", async () => {
    const { makePatient, makeDoctor } = await import("./engine-fixtures.js");
    const p = await makePatient(h);
    const r = await h.api().patch("/api/v1/users/me").set("Authorization", p.bearer).send({ fullName: "Renamed", role: "PLATFORM_ADMIN", status: "ACTIVE", mfaEnabled: false, id: "00000000-0000-4000-8000-000000000000", email: "x@example.test" });
    expect(r.status).toBe(200);
    const after = await h.prisma.user.findUniqueOrThrow({ where: { id: p.user.id } });
    expect(after).toMatchObject({ fullName: "Renamed", role: "PATIENT", email: p.user.email });
  });

  it("a doctor cannot approve or publish their own profile", async () => {
    const { makeDoctor } = await import("./engine-fixtures.js");
    const d = await makeDoctor(h, { status: "SUBMITTED" });
    const before = await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctor.id } });
    const r = await h.api().patch("/api/v1/doctors/me").set("Authorization", d.bearer).send({ bio: "Hello", publiclyBookable: true, verificationStatus: "VERIFIED", userId: "00000000-0000-4000-8000-000000000000", consultationFeePaise: 100 });
    expect(r.status).toBe(200);
    const after = await h.prisma.doctor.findUniqueOrThrow({ where: { id: d.doctor.id } });
    expect(after).toMatchObject({ publiclyBookable: false, verificationStatus: before.verificationStatus, userId: d.user.id });
  });

  it("nobody can register as an operator, whatever they send", async () => {
    for (const role of ["PLATFORM_ADMIN", "SUPPORT_AGENT", "RECEPTIONIST", "admin", ""]) {
      expect((await reg(uniqueEmail(), "long-enough-password-1", "Mallory", role)).status, role).toBe(400);
    }
  });
});

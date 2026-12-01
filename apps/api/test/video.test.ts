import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { insertAppt, makeDoctor, makePatient, makeStaff, makeVerifiedOrg, type H } from "./engine-fixtures.js";
import { DailyVideo, MockVideo } from "../src/adapters/video.js";
import { loadConfig } from "../src/platform/config.js";
import { testEnv } from "./helpers.js";

const video = new MockVideo();
const h = makeHarness({}, { video });
afterAll(() => h.close());

const inMin = (m: number) => new Date(Date.now() + m * 60_000);
const call = (bearer: string, method: "get" | "post", id: string, path = "") => h.api()[method](`/api/v1/appointments/${id}/video${path}`).set("Authorization", bearer);
const consultation = (appointmentId: string) => h.prisma.consultation.findUnique({ where: { appointmentId } });
const apptStatus = async (id: string) => (await h.prisma.appointment.findUniqueOrThrow({ where: { id } })).status;

async function visit(o: { startsInMin?: number; minutes?: number; status?: "CONFIRMED" | "CANCELLED" | "COMPLETED"; mode?: "ONLINE" | "IN_PERSON" } = {}) {
  const d = await makeDoctor(h);
  const p = await makePatient(h);
  const appt = await insertAppt(h, {
    doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(o.startsInMin ?? 2), minutes: o.minutes ?? 30,
    status: o.status ?? "CONFIRMED", mode: o.mode ?? "ONLINE", paymentMode: "ONLINE",
  });
  return { d, p, appt };
}

describe("waiting room", () => {
  it("a patient who arrives first waits WITHOUT a token; the doctor sees them waiting; once the doctor is in, the patient gets a token", async () => {
    const { d, p, appt } = await visit();
    const tokensBefore = video.tokens.length;

    const wait = await call(p.bearer, "post", appt.id, "/join");
    expect(wait.status).toBe(200);
    expect(wait.body.data).toMatchObject({ state: "WAITING_ROOM", role: "PATIENT", doctorPresent: false });
    expect(wait.body.data.joinUrl).toBeUndefined();
    expect(video.tokens.length).toBe(tokensBefore); // no token, and no room opened for a lone patient
    expect((await consultation(appt.id))?.providerRoomId ?? null).toBeNull();

    const seen = await call(d.bearer, "get", appt.id);
    expect(seen.body.data).toMatchObject({ state: "OPEN", role: "DOCTOR", patientWaiting: true });

    const doc = await call(d.bearer, "post", appt.id, "/join");
    expect(doc.status).toBe(200);
    expect(doc.body.data.joinUrl).toMatch(/^https:\/\/video\.example\.test\/mock-[^?]+\?t=/);
    expect(doc.headers["cache-control"]).toContain("no-store");

    expect((await call(p.bearer, "get", appt.id)).body.data.state).toBe("READY");
    const pat = await call(p.bearer, "post", appt.id, "/join");
    expect(pat.body.data.joinUrl).toMatch(/\?t=/);

    // Both on the call: the appointment moved on by itself, as the doctor.
    expect(await apptStatus(appt.id)).toBe("IN_PROGRESS");
    const c = (await consultation(appt.id))!;
    expect(c).toMatchObject({ status: "IN_PROGRESS" });
    expect(c.doctorJoinedAt).toBeTruthy();
    expect(c.patientJoinedAt).toBeTruthy();
    const roomTokens = video.tokens.filter((t) => t.roomId === c.providerRoomId);
    expect(roomTokens.map((t) => t.role).sort()).toEqual(["DOCTOR", "PATIENT"]);
    // A token never outlives the visit window (end + grace).
    const closes = appt.endsAt.getTime() + h.cfg.VIDEO_JOIN_GRACE_MINUTES * 60_000;
    for (const t of roomTokens) expect(t.expiresAt.getTime()).toBe(closes);
  });

  it("two simultaneous doctor joins create ONE room", async () => {
    const { d, appt } = await visit();
    const before = [...video.rooms.values()].filter((r) => r.appointmentId === appt.id).length;
    expect(before).toBe(0);
    const rs = await Promise.all(Array.from({ length: 6 }, () => call(d.bearer, "post", appt.id, "/join")));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const rooms = [...video.rooms.entries()].filter(([, r]) => r.appointmentId === appt.id);
    const open = rooms.filter(([, r]) => !r.closed);
    expect(open).toHaveLength(1); // losers' rooms were closed
    expect((await consultation(appt.id))?.providerRoomId).toBe(open[0]![0]);
    for (const r of rs) expect(r.body.data.joinUrl).toContain(open[0]![0]);
  });
});

describe("who and when", () => {
  it("too early: 409 with the opening time, no room, no token", async () => {
    const { p, appt } = await visit({ startsInMin: 60 });
    const r = await call(p.bearer, "post", appt.id, "/join");
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("VIDEO_NOT_OPEN");
    expect(new Date(r.body.error.details.opensAt).getTime()).toBe(appt.startsAt.getTime() - h.cfg.VIDEO_JOIN_EARLY_MINUTES * 60_000);
    expect((await call(p.bearer, "get", appt.id)).body.data.state).toBe("NOT_OPEN");
  });

  it("after the window has closed: ended, for both", async () => {
    const { d, p, appt } = await visit({ startsInMin: -120, minutes: 30 });
    for (const b of [d.bearer, p.bearer]) {
      expect((await call(b, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_ENDED");
      expect((await call(b, "get", appt.id)).body.data.state).toBe("ENDED");
    }
  });

  it("a cancelled appointment cannot be joined; an in-person one is not a video visit at all", async () => {
    const c = await visit({ status: "CANCELLED" });
    expect((await call(c.p.bearer, "post", c.appt.id, "/join")).body.error.code).toBe("VIDEO_UNAVAILABLE");
    const ip = await visit({ mode: "IN_PERSON" });
    expect((await call(ip.p.bearer, "post", ip.appt.id, "/join")).status).toBe(404);
    expect((await call(ip.d.bearer, "get", ip.appt.id)).status).toBe(404);
  });

  it("only the two people on the visit; everyone else (another patient, another doctor, signed out) is turned away", async () => {
    const { appt } = await visit();
    const stranger = await makePatient(h);
    const otherDoc = await makeDoctor(h);
    expect((await call(stranger.bearer, "post", appt.id, "/join")).status).toBe(404);
    expect((await call(stranger.bearer, "get", appt.id)).status).toBe(404);
    expect((await call(otherDoc.bearer, "post", appt.id, "/join")).status).toBe(404);
    expect((await call(otherDoc.bearer, "post", appt.id, "/end")).status).toBe(404);
    expect((await h.api().post(`/api/v1/appointments/${appt.id}/video/join`)).status).toBe(401);
    expect(video.tokens.some((t) => t.userId === stranger.user.id || t.userId === otherDoc.user.id)).toBe(false);
  });

  it("front-desk staff of the doctor's own clinic are not on the call: no waiting room, no link, no ending it", async () => {
    const { org } = await makeVerifiedOrg(h);
    const d = await makeDoctor(h, { orgId: org.id });
    const p = await makePatient(h);
    const staff = await makeStaff(h, org.id, "RECEPTIONIST");
    const appt = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(2), minutes: 30, status: "CONFIRMED", mode: "ONLINE", paymentMode: "ONLINE" });
    await call(d.bearer, "post", appt.id, "/join");
    for (const [m, path] of [["get", ""], ["post", "/join"], ["post", "/end"]] as const) {
      const r = await call(staff.bearer, m, appt.id, path);
      expect([403, 404], `${m} ${path}`).toContain(r.status);
      expect(r.body.data?.joinUrl).toBeUndefined();
    }
    expect(video.tokens.some((t) => t.userId === staff.user.id)).toBe(false);
    expect((await call(d.bearer, "get", appt.id)).body.data.state).toBe("OPEN"); // the visit was not ended by them
  });

  it("a family member's visit is joined by the account holder who booked it", async () => {
    const d = await makeDoctor(h);
    const p = await makePatient(h);
    const dep = await h.prisma.patientDependent.create({ data: { patientId: p.patient.id, fullName: "Test Child", relationship: "CHILD", dob: new Date("2018-01-01") } });
    const appt = await insertAppt(h, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, dependentId: dep.id, startsAt: inMin(2), minutes: 30, status: "CONFIRMED", mode: "ONLINE", paymentMode: "ONLINE" });
    expect((await call(d.bearer, "post", appt.id, "/join")).status).toBe(200);
    expect((await call(p.bearer, "post", appt.id, "/join")).body.data.joinUrl).toMatch(/\?t=/);
  });
});

describe("ending", () => {
  it("only the doctor ends it; the room closes, the visit completes, nobody can rejoin, and ending twice is harmless", async () => {
    const { d, p, appt } = await visit();
    await call(d.bearer, "post", appt.id, "/join");
    await call(p.bearer, "post", appt.id, "/join");
    const roomId = (await consultation(appt.id))!.providerRoomId!;

    expect((await call(p.bearer, "post", appt.id, "/end")).status).toBe(403);
    expect(video.rooms.get(roomId)!.closed).toBe(false);

    const end = await call(d.bearer, "post", appt.id, "/end");
    expect(end.status).toBe(200);
    expect(end.body.data.state).toBe("ENDED");
    expect(video.rooms.get(roomId)!.closed).toBe(true);
    expect(await apptStatus(appt.id)).toBe("COMPLETED");
    expect((await consultation(appt.id))?.endedAt).toBeTruthy();

    expect((await call(p.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_ENDED");
    expect((await call(d.bearer, "post", appt.id, "/join")).body.error.code).toBe("VIDEO_ENDED");
    const again = await call(d.bearer, "post", appt.id, "/end");
    expect(again.status).toBe(200);
    expect(video.rooms.get(roomId)!.closed).toBe(true);
    const audits = await h.prisma.auditLog.findMany({ where: { entityId: appt.id, action: { startsWith: "consultation." } } });
    expect(audits.filter((a) => a.action === "consultation.end")).toHaveLength(1);
  });

  it("a room that cannot be closed does not block the doctor from finishing the visit", async () => {
    const { d, p, appt } = await visit();
    await call(d.bearer, "post", appt.id, "/join");
    await call(p.bearer, "post", appt.id, "/join");
    video.failNext.push({ op: "closeRoom" });
    expect((await call(d.bearer, "post", appt.id, "/end")).status).toBe(200);
    expect(await apptStatus(appt.id)).toBe("COMPLETED");
  });
});

describe("when the video service fails", () => {
  it("a failed room creation is a plain 503 and leaves nothing half-done; the retry works", async () => {
    const { d, appt } = await visit();
    video.failNext.push({ op: "createRoom" });
    const bad = await call(d.bearer, "post", appt.id, "/join");
    expect(bad.status).toBe(503);
    expect(bad.body.error.code).toBe("VIDEO_UNAVAILABLE");
    expect(JSON.stringify(bad.body)).not.toMatch(/HTTP|daily|timed out/i); // provider details never reach the app
    const c = await consultation(appt.id);
    expect(c?.doctorJoinedAt ?? null).toBeNull(); // the doctor is not recorded as present, so the patient is not let into an empty room
    expect((await call(d.bearer, "post", appt.id, "/join")).status).toBe(200);
  });

  it("a failed token is a 503 and the patient is not marked in the call or the appointment advanced", async () => {
    const { d, p, appt } = await visit();
    await call(d.bearer, "post", appt.id, "/join");
    video.failNext.push({ op: "issueToken" });
    expect((await call(p.bearer, "post", appt.id, "/join")).status).toBe(503);
    expect(await apptStatus(appt.id)).toBe("CONFIRMED");
    expect((await consultation(appt.id))?.patientJoinedAt ?? null).toBeNull();
    expect((await call(p.bearer, "post", appt.id, "/join")).status).toBe(200);
  });
});

describe("the switch and the configuration", () => {
  it("with online consultations off, the video endpoints refuse", async () => {
    const off = makeHarness({ ONLINE_CONSULTS_ENABLED: "false" });
    try {
      const { d, p } = await (async () => ({ d: await makeDoctor(off as unknown as H), p: await makePatient(off as unknown as H) }))();
      const appt = await insertAppt(off as unknown as H, { doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: inMin(2), minutes: 30, status: "CONFIRMED", mode: "ONLINE", paymentMode: "ONLINE" });
      const r = await off.api().post(`/api/v1/appointments/${appt.id}/video/join`).set("Authorization", p.bearer);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("MODE_NOT_OFFERED");
    } finally { await off.close(); }
  });

  it("production refuses online consultations on the mock video provider, and Daily needs its key and domain", () => {
    const prod = { ...testEnv(), NODE_ENV: "production" } as Record<string, string>;
    expect(() => loadConfig({ ...prod, ONLINE_CONSULTS_ENABLED: "true", VIDEO_PROVIDER: "mock" } as never)).toThrow(/real video provider/);
    expect(() => loadConfig({ ...testEnv(), VIDEO_PROVIDER: "daily" } as never)).toThrow(/DAILY_API_KEY and DAILY_DOMAIN/);
    expect(() => loadConfig({ ...testEnv(), VIDEO_PROVIDER: "daily", DAILY_API_KEY: "k", DAILY_DOMAIN: "example" } as never)).not.toThrow();
  });
});

describe("Daily adapter (against a fake HTTP layer; never run against a live account)", () => {
  const make = (reply: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => { status: number; body?: unknown }) => {
    const seen: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = [];
    const v = new DailyVideo({
      apiKey: "daily-key", domain: "example",
      fetch: async (url, init) => {
        seen.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
        const r = reply(url, init);
        return { ok: r.status < 300, status: r.status, text: async () => (r.body === undefined ? "" : JSON.stringify(r.body)) };
      },
    });
    return { v, seen };
  };

  it("creates a private, expiring, two-person room and a personal owner/participant token", async () => {
    const { v, seen } = make((url) => (url.endsWith("/v1/rooms") ? { status: 200, body: { name: "dc-abc", url: "https://example.daily.co/dc-abc" } } : { status: 200, body: { token: "tok" } }));
    const exp = new Date("2030-01-01T10:00:00Z");
    const appointmentId = "appointment-id-that-must-not-leak"; // distinctive: a short id like "a1" can occur by chance inside the random hex name
    const room = await v.createRoom({ appointmentId, expiresAt: exp });
    expect(room).toEqual({ roomId: "dc-abc", url: "https://example.daily.co/dc-abc" });
    expect(seen[0]!.headers.Authorization).toBe("Bearer daily-key");
    expect(seen[0]!.body).toMatchObject({ privacy: "private", properties: { exp: exp.getTime() / 1000, eject_at_room_exp: true, max_participants: 2, enable_screenshare: false } });
    expect(String((seen[0]!.body as { name: string }).name)).toMatch(/^dc-[0-9a-f]{32}$/); // unguessable; no appointment id in it
    expect(JSON.stringify(seen[0]!.body)).not.toContain(appointmentId);

    expect((await v.issueToken({ roomId: "dc-abc", userId: "u1", displayName: "Doctor", role: "DOCTOR", expiresAt: exp })).token).toBe("tok");
    expect(seen[1]!.body).toMatchObject({ properties: { room_name: "dc-abc", is_owner: true, exp: exp.getTime() / 1000, eject_at_token_exp: true } });
    await v.issueToken({ roomId: "dc-abc", userId: "u2", displayName: "Patient", role: "PATIENT", expiresAt: exp });
    expect((seen[2]!.body as { properties: { is_owner: boolean } }).properties.is_owner).toBe(false);
    expect(v.roomUrl("dc-abc")).toBe("https://example.daily.co/dc-abc");
  });

  it("separates outages (retryable) from rejections, and treats an already-deleted room as closed", async () => {
    await expect(make(() => ({ status: 503 })).v.createRoom({ appointmentId: "a", expiresAt: new Date() })).rejects.toMatchObject({ retryable: true });
    await expect(make(() => ({ status: 400 })).v.createRoom({ appointmentId: "a", expiresAt: new Date() })).rejects.toMatchObject({ retryable: false });
    await expect(make(() => ({ status: 404 })).v.closeRoom("gone")).resolves.toBeUndefined();
    await expect(make(() => ({ status: 500 })).v.closeRoom("x")).rejects.toMatchObject({ retryable: true });
  });
});

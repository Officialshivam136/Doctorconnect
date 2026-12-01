import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { makeDoctor, makePatient } from "./engine-fixtures.js";
import { settleAll } from "./payments-fixtures.js";
import { makeOperator, visit } from "./engagement-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const get = (path: string, bearer?: string) => { const r = h.api().get(`/api/v1${path}`); return bearer ? r.set("Authorization", bearer) : r; };
const send = (method: "post" | "patch" | "delete", path: string, bearer: string, body?: object) => h.api()[method](`/api/v1${path}`).set("Authorization", bearer).send(body);
const publicDoctor = async (id: string) => (await get(`/doctors/${id}`)).body.data;

describe("writing a review", () => {
  it("only the patient who booked a completed visit can review it, once, and the rating shows on the public profile", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const a = await visit(h, d, p);
    expect((await get(`/appointments/${a.id}/review`, p.bearer)).body.data).toMatchObject({ review: null, canReview: true, canEdit: false });

    expect((await send("post", `/appointments/${a.id}/review`, other.bearer, { rating: 5 })).status).toBe(404); // not their visit: indistinguishable from missing
    expect((await send("post", `/appointments/${a.id}/review`, d.bearer, { rating: 5 })).status).toBe(403); // the doctor cannot review themselves
    for (const bad of [{ rating: 0 }, { rating: 6 }, { rating: 4.5 }, {}, { rating: 5, comment: "x".repeat(501) }, { rating: 5, extra: 1 }]) {
      expect((await send("post", `/appointments/${a.id}/review`, p.bearer, bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }

    const r = await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 4, comment: "  Listened carefully.  " });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ rating: 4, comment: "Listened carefully.", status: "PUBLISHED" });
    expect((await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 1 })).body.error.code).toBe("ALREADY_REVIEWED");

    const pub = await publicDoctor(d.doctor.id);
    expect(pub.rating).toEqual({ average: 4, count: 1 });
    expect(pub.reviews).toHaveLength(1);
    expect(JSON.stringify(pub.reviews)).not.toMatch(new RegExp(p.user.fullName)); // no reviewer identity
    expect((await get(`/appointments/${a.id}/review`, p.bearer)).body.data).toMatchObject({ canReview: false, canEdit: true, review: { rating: 4 } });
  });

  it("refuses a visit that is not completed, or was too long ago", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const upcoming = await visit(h, d, p, { daysAgo: -3, status: "CONFIRMED" });
    expect((await send("post", `/appointments/${upcoming.id}/review`, p.bearer, { rating: 5 })).body.error.code).toBe("NOT_COMPLETED");
    const noShow = await visit(h, await makeDoctor(h), p, { status: "NO_SHOW" });
    expect((await send("post", `/appointments/${noShow.id}/review`, p.bearer, { rating: 5 })).body.error.code).toBe("NOT_COMPLETED");
    const old = await visit(h, d, p, { daysAgo: 45 });
    expect((await send("post", `/appointments/${old.id}/review`, p.bearer, { rating: 5 })).body.error.code).toBe("REVIEW_WINDOW_CLOSED");
    expect((await get(`/appointments/${old.id}/review`, p.bearer)).body.data.canReview).toBe(false);
  });

  it("a visit booked for a family member is reviewed by the account that booked it", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const dep = await h.prisma.patientDependent.create({ data: { patientId: p.patient.id, fullName: "Child Sample", relationship: "CHILD" } });
    const a = await visit(h, d, p, { dependentId: dep.id });
    const r = await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 5 });
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.body)).not.toContain("Child Sample");
  });

  it("can be edited for a week, deleted, and written again", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await visit(h, d, p);
    await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 2, comment: "Long wait." });
    const edit = await send("patch", `/appointments/${a.id}/review`, p.bearer, { rating: 3, comment: null });
    expect(edit.body.data).toMatchObject({ rating: 3, comment: null });
    expect(edit.body.data.editedAt).toBeTruthy();
    expect((await send("patch", `/appointments/${a.id}/review`, p.bearer, {})).status).toBe(400);

    await h.prisma.review.update({ where: { appointmentId: a.id }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
    expect((await send("patch", `/appointments/${a.id}/review`, p.bearer, { rating: 5 })).body.error.code).toBe("EDIT_WINDOW_CLOSED");

    expect((await send("delete", `/appointments/${a.id}/review`, p.bearer)).status).toBe(200);
    expect((await publicDoctor(d.doctor.id)).rating).toBeNull(); // a deleted review is gone, and no rating is invented
    expect((await send("delete", `/appointments/${a.id}/review`, p.bearer)).status).toBe(404);
    expect((await get(`/appointments/${a.id}/review`, p.bearer)).body.data.canReview).toBe(true);
    const again = await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 5 });
    expect(again.status).toBe(201);
    expect((await publicDoctor(d.doctor.id)).rating).toEqual({ average: 5, count: 1 });
  });

  it("two simultaneous submissions produce exactly one review", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await visit(h, d, p);
    const rs = await Promise.all([1, 2, 3, 4].map((i) => send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 1 + (i % 5) })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await h.prisma.review.count({ where: { appointmentId: a.id } })).toBe(1);
  });
});

describe("the doctor's view and moderation", () => {
  it("shows the doctor their average, a rating breakdown and the reviews, without who wrote them", async () => {
    const d = await makeDoctor(h);
    for (const [i, [rating, comment]] of ([[5, "Great"], [5, undefined], [3, "Fine"]] as const).entries()) {
      const p = await makePatient(h);
      await send("post", `/appointments/${(await visit(h, d, p, { daysAgo: 2 + i })).id}/review`, p.bearer, { rating, comment });
    }
    const r = await get("/reviews/mine", d.bearer);
    expect(r.status).toBe(200);
    expect(r.body.data.summary).toEqual({ count: 3, average: 4.3, distribution: { 1: 0, 2: 0, 3: 1, 4: 0, 5: 2 } });
    expect(r.body.data.reviews).toHaveLength(3);
    expect(Object.keys(r.body.data.reviews[0]).sort()).toEqual(["comment", "createdAt", "editedAt", "id", "rating", "reported", "status", "visitDate"]);
    expect((await get("/reviews/mine", (await makePatient(h)).bearer)).status).toBe(403);
    expect((await get("/reviews/mine")).status).toBe(401);
  });

  it("a doctor can report a review; a moderator hides it (with a reason) and can restore it", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), admin = await makeOperator(h, "PLATFORM_ADMIN");
    const a = await visit(h, d, p);
    const id = (await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 1, comment: "Unfair complaint" })).body.data.id;

    expect((await send("post", `/reviews/${id}/report`, (await makeDoctor(h)).bearer, { reason: "Not mine to report" })).status).toBe(404); // another doctor's review
    expect((await send("post", `/reviews/${id}/report`, d.bearer, { reason: "no" })).status).toBe(400);
    expect((await send("post", `/reviews/${id}/report`, d.bearer, { reason: "This patient was never seen by me." })).body.data).toEqual({ reported: true });

    const queue = await get("/admin/reviews?reported=true", admin.bearer);
    const row = queue.body.data.find((x: { id: string }) => x.id === id);
    expect(row).toMatchObject({ rating: 1, reportReason: "This patient was never seen by me.", doctor: { id: d.doctor.id } });
    expect(JSON.stringify(row)).not.toContain(p.user.fullName); // moderators do not see the reviewer either
    expect((await get("/admin/reviews", d.bearer)).status).toBe(403);
    expect((await send("post", `/admin/reviews/${id}/hide`, admin.bearer, { reason: "x" })).status).toBe(400);

    expect((await send("post", `/admin/reviews/${id}/hide`, admin.bearer, { reason: "Not about the visit" })).body.data.status).toBe("HIDDEN");
    expect((await publicDoctor(d.doctor.id)).rating).toBeNull();
    expect((await get("/reviews/mine", d.bearer)).body.data.reviews).toHaveLength(0);
    expect((await send("patch", `/appointments/${a.id}/review`, p.bearer, { rating: 5 })).body.error.code).toBe("REVIEW_HIDDEN"); // cannot edit their way back in
    expect((await get(`/appointments/${a.id}/review`, p.bearer)).body.data).toMatchObject({ canEdit: false, review: { status: "HIDDEN" } });

    expect((await send("post", `/admin/reviews/${id}/publish`, admin.bearer)).body.data.status).toBe("PUBLISHED");
    expect((await publicDoctor(d.doctor.id)).rating).toEqual({ average: 1, count: 1 });
    const actions = (await h.prisma.auditLog.findMany({ where: { entity: "Review", entityId: id } })).map((l) => l.action).sort();
    expect(actions).toEqual(["review.created", "review.hidden", "review.reported", "review.restored"]);
  });

  it("a support agent cannot moderate reviews", async () => {
    const agent = await makeOperator(h, "SUPPORT_AGENT");
    expect((await get("/admin/reviews", agent.bearer)).status).toBe(403);
  });

  it("tells the doctor, in the inbox and by email, without saying who or what was written", async () => {
    const d = await makeDoctor(h), p = await makePatient(h);
    const a = await visit(h, d, p);
    await send("post", `/appointments/${a.id}/review`, p.bearer, { rating: 2, comment: "Secret remark about my knee" });
    await settleAll(h);
    const inbox = await get("/notifications", d.bearer);
    const n = inbox.body.data.find((x: { template: string }) => x.template === "review_received");
    expect(n).toBeTruthy();
    expect(JSON.stringify(n)).not.toMatch(/knee|Secret|Test PATIENT/);
    expect(h.notifier.to(d.user.email!).some((m) => m.subject === "You have a new review")).toBe(true);
  });
});

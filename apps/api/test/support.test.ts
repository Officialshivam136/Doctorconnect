import { afterAll, describe, expect, it } from "vitest";
import { makeHarness } from "./helpers.js";
import { makeDoctor, makePatient } from "./engine-fixtures.js";
import { makeOperator, visit } from "./engagement-fixtures.js";

const h = makeHarness();
afterAll(() => h.close());
const get = (path: string, bearer?: string) => { const r = h.api().get(`/api/v1${path}`); return bearer ? r.set("Authorization", bearer) : r; };
const post = (path: string, bearer: string, body: object = {}) => h.api().post(`/api/v1${path}`).set("Authorization", bearer).send(body);
const patch = (path: string, bearer: string, body: object) => h.api().patch(`/api/v1${path}`).set("Authorization", bearer).send(body);
const file = (bearer: string, over: object = {}) => post("/support/complaints", bearer, { category: "PAYMENT", subject: "Charged twice", description: "I was charged twice for one visit last week.", ...over });

describe("filing a support request", () => {
  it("any patient or doctor can file one and read it back; the text is stored encrypted", async () => {
    const p = await makePatient(h), d = await makeDoctor(h);
    const r = await file(p.bearer);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ category: "PAYMENT", subject: "Charged twice", status: "OPEN" });
    expect(r.body.data.ticket).toMatch(/^DC-\d+$/);

    const one = await get(`/support/complaints/${r.body.data.id}`, p.bearer);
    expect(one.body.data.messages).toEqual([expect.objectContaining({ from: "YOU", body: "I was charged twice for one visit last week." })]);
    const stored = await h.prisma.complaintMessage.findFirstOrThrow({ where: { complaintId: r.body.data.id } });
    expect(stored.body).not.toContain("charged twice");
    expect(stored.body.startsWith("enc:v1:")).toBe(true);

    expect((await file(d.bearer, { category: "TECHNICAL", subject: "Calendar bug" })).status).toBe(201);
    expect((await get("/support/complaints", p.bearer)).body.data).toHaveLength(1);
  });

  it("validates, requires a session, and caps open requests", async () => {
    const p = await makePatient(h);
    expect((await h.api().post("/api/v1/support/complaints").send({})).status).toBe(401);
    for (const bad of [{ subject: "ab" }, { description: "short" }, { category: "NOPE" }, { subject: "x".repeat(121) }, { extra: 1 }]) expect((await file(p.bearer, bad)).status, JSON.stringify(bad)).toBe(400);
    for (let i = 0; i < 5; i++) expect((await file(p.bearer, { subject: `Problem number ${i}` })).status).toBe(201);
    const sixth = await file(p.bearer);
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.code).toBe("TOO_MANY_OPEN");
  });

  it("can point at the person's own appointment, never someone else's", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), other = await makePatient(h);
    const a = await visit(h, d, p);
    expect((await file(other.bearer, { appointmentId: a.id })).status).toBe(404);
    expect((await file(p.bearer, { appointmentId: a.id })).status).toBe(201);
    expect((await file(d.bearer, { appointmentId: a.id })).status).toBe(201); // the doctor is on the visit too
    expect((await file(p.bearer, { appointmentId: "11111111-1111-4111-8111-111111111111" })).status).toBe(404);
  });

  it("is private: other people get 404", async () => {
    const p = await makePatient(h), other = await makePatient(h);
    const id = (await file(p.bearer)).body.data.id;
    expect((await get(`/support/complaints/${id}`, other.bearer)).status).toBe(404);
    expect((await post(`/support/complaints/${id}/messages`, other.bearer, { body: "hello" })).status).toBe(404);
    expect((await get("/support/complaints", other.bearer)).body.data).toHaveLength(0);
  });
});

describe("the support queue", () => {
  it("staff reply, the person is told, internal notes stay internal", async () => {
    const p = await makePatient(h), agent = await makeOperator(h, "SUPPORT_AGENT");
    const c = (await file(p.bearer)).body.data;

    const queue = await get("/admin/complaints?status=OPEN", agent.bearer);
    expect(queue.body.data.find((x: { id: string }) => x.id === c.id)).toMatchObject({ status: "OPEN", filer: { name: p.user.fullName, role: "PATIENT" }, assignedTo: null });

    const note = await post(`/admin/complaints/${c.id}/messages`, agent.bearer, { body: "Checked the gateway: duplicate capture confirmed.", internal: true });
    expect(note.status).toBe(201);
    expect(await h.prisma.notification.count({ where: { userId: p.user.id, template: "complaint_updated" } })).toBe(0); // nothing for a private note
    expect((await get(`/admin/complaints/${c.id}`, agent.bearer)).body.data.status).toBe("OPEN");

    const reply = await post(`/admin/complaints/${c.id}/messages`, agent.bearer, { body: "Sorry about that. A refund has been started." });
    expect(reply.body.data).toMatchObject({ status: "IN_PROGRESS", assignedTo: { id: agent.user.id } });
    expect(reply.body.data.messages.map((m: { internal: boolean }) => m.internal)).toEqual([false, true, false]);

    const mine = await get(`/support/complaints/${c.id}`, p.bearer);
    expect(mine.body.data.messages.map((m: { from: string }) => m.from)).toEqual(["YOU", "SUPPORT"]);
    expect(JSON.stringify(mine.body)).not.toMatch(/gateway|duplicate capture/); // the note never reaches the person
    expect(JSON.stringify(mine.body)).not.toContain(agent.user.fullName);

    const inbox = (await get("/notifications", p.bearer)).body.data.find((n: { template: string }) => n.template === "complaint_updated");
    expect(inbox).toMatchObject({ complaintId: c.id, title: "An update on your support request" });
    expect(inbox.body).toContain(c.ticket);
    expect(JSON.stringify(inbox)).not.toMatch(/refund/); // the inbox says there is news, not what it is
  });

  it("the person can reply; writing to a resolved request reopens it; a closed one is final", async () => {
    const p = await makePatient(h), agent = await makeOperator(h, "SUPPORT_AGENT");
    const c = (await file(p.bearer)).body.data;
    expect((await patch(`/admin/complaints/${c.id}`, agent.bearer, { status: "RESOLVED" })).body.data).toMatchObject({ status: "RESOLVED" });
    expect((await h.prisma.complaint.findUniqueOrThrow({ where: { id: c.id } })).resolvedAt).toBeTruthy();
    expect(await h.prisma.notification.count({ where: { userId: p.user.id, template: "complaint_updated", channel: "IN_APP" } })).toBe(1);

    const back = await post(`/support/complaints/${c.id}/messages`, p.bearer, { body: "It has not arrived yet." });
    expect(back.status).toBe(201);
    expect(back.body.data.status).toBe("OPEN");
    expect(back.body.data.resolvedAt).toBeNull();

    await patch(`/admin/complaints/${c.id}`, agent.bearer, { status: "CLOSED" });
    expect((await post(`/support/complaints/${c.id}/messages`, p.bearer, { body: "Hello?" })).body.error.code).toBe("CLOSED");
    expect((await post(`/admin/complaints/${c.id}/messages`, agent.bearer, { body: "Hello?" })).body.error.code).toBe("CLOSED");
  });

  it("filters by status, assignee and ticket number, and can be assigned", async () => {
    const p = await makePatient(h), agent = await makeOperator(h, "SUPPORT_AGENT"), admin = await makeOperator(h, "PLATFORM_ADMIN");
    const c = (await file(p.bearer)).body.data;
    const ticketNo = Number(c.ticket.slice(3));
    expect((await get(`/admin/complaints?ticket=${ticketNo}`, agent.bearer)).body.data.map((x: { id: string }) => x.id)).toEqual([c.id]);
    expect((await get(`/admin/complaints?ticket=${ticketNo}&assigned=unassigned`, agent.bearer)).body.data).toHaveLength(1);
    expect((await patch(`/admin/complaints/${c.id}`, admin.bearer, { assignToMe: true })).body.data.assignedTo.id).toBe(admin.user.id);
    expect((await get(`/admin/complaints?ticket=${ticketNo}&assigned=me`, agent.bearer)).body.data).toHaveLength(0);
    expect((await get(`/admin/complaints?ticket=${ticketNo}&assigned=me`, admin.bearer)).body.data).toHaveLength(1);
    expect((await patch(`/admin/complaints/${c.id}`, admin.bearer, {})).status).toBe(400);
    expect((await get("/admin/complaints?status=BOGUS", admin.bearer)).status).toBe(400);
  });

  it("shows staff the appointment's date and doctor but never medical content, and audits who looked", async () => {
    const d = await makeDoctor(h), p = await makePatient(h), agent = await makeOperator(h, "SUPPORT_AGENT");
    const a = await visit(h, d, p);
    await h.prisma.appointment.update({ where: { id: a.id }, data: { reason: "secret" } });
    const c = (await file(p.bearer, { appointmentId: a.id })).body.data;
    const view = await get(`/admin/complaints/${c.id}`, agent.bearer);
    expect(view.body.data.appointment).toMatchObject({ id: a.id, status: "COMPLETED", doctorName: d.doctor.displayName });
    expect(JSON.stringify(view.body)).not.toContain("secret");
    expect(view.body.data.filer).toMatchObject({ email: p.user.email, role: "PATIENT" });
    expect(await h.prisma.auditLog.count({ where: { action: "complaint.viewed", entityId: c.id, actorId: agent.user.id } })).toBe(1);
  });

  it("is closed to everyone but support staff and admins", async () => {
    const p = await makePatient(h), d = await makeDoctor(h);
    const c = (await file(p.bearer)).body.data;
    for (const who of [p, d]) {
      expect((await get("/admin/complaints", who.bearer)).status).toBe(403);
      expect((await get(`/admin/complaints/${c.id}`, who.bearer)).status).toBe(403);
      expect((await post(`/admin/complaints/${c.id}/messages`, who.bearer, { body: "hi" })).status).toBe(403);
      expect((await patch(`/admin/complaints/${c.id}`, who.bearer, { status: "CLOSED" })).status).toBe(403);
    }
    expect((await get("/admin/complaints")).status).toBe(401);
    expect((await get("/admin/complaints/not-a-uuid", (await makeOperator(h, "SUPPORT_AGENT")).bearer)).status).toBe(404);
  });
});

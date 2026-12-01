import type { Complaint, ComplaintStatus, Prisma, PrismaClient, Role } from "@prisma/client";
import { AppError, notFound } from "../../platform/errors.js";
import { openField, sealField } from "../../platform/field-crypto.js";
import type { Config } from "../../platform/config.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { AuditService } from "../audit/audit.service.js";
import type { NotificationsService } from "../notifications/notifications.service.js";

const MAX_OPEN = 5;
export const ticketLabel = (n: number) => `DC-${n}`;
const ACTIVE: ComplaintStatus[] = ["OPEN", "IN_PROGRESS"];

type Actor = { id: string; role: Role };

/**
 * Support requests. The person who filed one sees the thread and only the replies meant for them; staff also see (and can
 * write) internal notes. Message text is stored encrypted because people describe their visits in it. Staff never see
 * medical records here: a request can only point at an appointment, and shows its date and doctor.
 */
export class SupportService {
  constructor(
    private prisma: PrismaClient, private appts: AppointmentsService, private notifications: NotificationsService, private audit: AuditService,
    private cfg: Pick<Config, "DATA_ENC_KEY" | "MFA_ENC_KEY">, private clock: () => Date = () => new Date(),
  ) {}
  private get key() { return this.cfg.DATA_ENC_KEY ?? this.cfg.MFA_ENC_KEY; }

  private summary(c: Complaint) {
    return { id: c.id, ticket: ticketLabel(c.ticketNo), category: c.category, subject: c.subject, status: c.status, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(), resolvedAt: c.resolvedAt?.toISOString() ?? null };
  }

  // ───────────── The person who filed it ─────────────
  async create(user: Actor, input: { category: Complaint["category"]; subject: string; description: string; appointmentId?: string }) {
    if (await this.prisma.complaint.count({ where: { userId: user.id, status: { in: ACTIVE } } }) >= MAX_OPEN) {
      throw new AppError("TOO_MANY_OPEN", 409, `You already have ${MAX_OPEN} open support requests. Please wait for a reply, or add to an existing one.`);
    }
    if (input.appointmentId) await this.appts.participantFor(user.id, input.appointmentId); // 404 unless it is theirs
    const c = await this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.create({
        data: {
          userId: user.id, appointmentId: input.appointmentId, category: input.category, subject: input.subject,
          messages: { create: { authorId: user.id, authorRole: user.role, body: sealField(input.description, this.key) } },
        },
      });
      await this.audit.record({ actorId: user.id, action: "complaint.created", entity: "Complaint", entityId: row.id, metadata: { category: input.category } }, undefined, tx);
      return row;
    });
    return this.summary(c);
  }

  async listMine(userId: string, q: { skip: number; take: number }) {
    const where = { userId };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.complaint.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take }),
      this.prisma.complaint.count({ where }),
    ]);
    return { rows: rows.map((c) => this.summary(c)), total };
  }

  private async own(userId: string, id: string) {
    const c = await this.prisma.complaint.findFirst({ where: { id, userId } });
    if (!c) throw notFound("Support request not found"); // another person's id looks the same as a missing one
    return c;
  }

  async getMine(userId: string, id: string) {
    const c = await this.own(userId, id);
    const messages = await this.prisma.complaintMessage.findMany({ where: { complaintId: id, internal: false }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return {
      ...this.summary(c), appointmentId: c.appointmentId,
      messages: messages.map((m) => ({ id: m.id, from: m.authorId === userId ? "YOU" : "SUPPORT", body: openField(m.body, this.key), createdAt: m.createdAt.toISOString() })),
    };
  }

  async reply(user: Actor, id: string, body: string) {
    const c = await this.own(user.id, id);
    if (c.status === "CLOSED") throw new AppError("CLOSED", 409, "This request is closed. Please start a new one.");
    await this.prisma.$transaction(async (tx) => {
      await tx.complaintMessage.create({ data: { complaintId: id, authorId: user.id, authorRole: user.role, body: sealField(body, this.key) } });
      // Writing back to a resolved request reopens it, so it returns to the queue.
      await tx.complaint.update({ where: { id }, data: { status: c.status === "RESOLVED" ? "OPEN" : c.status, resolvedAt: c.status === "RESOLVED" ? null : c.resolvedAt } });
    });
    return this.getMine(user.id, id);
  }

  // ───────────── Staff ─────────────
  async staffList(staff: Actor, q: { status?: ComplaintStatus; assigned?: "me" | "unassigned"; ticket?: number; skip: number; take: number }) {
    const where: Prisma.ComplaintWhereInput = {
      ...(q.status && { status: q.status }), ...(q.ticket && { ticketNo: q.ticket }),
      ...(q.assigned === "me" && { assignedToId: staff.id }), ...(q.assigned === "unassigned" && { assignedToId: null }),
    };
    const waiting = q.status === "OPEN" || q.status === "IN_PROGRESS";
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.complaint.findMany({
        where, orderBy: [{ createdAt: waiting ? "asc" : "desc" }, { id: "asc" }], skip: q.skip, take: q.take,
        include: { user: { select: { id: true, fullName: true, role: true } }, assignedTo: { select: { id: true, fullName: true } } },
      }),
      this.prisma.complaint.count({ where }),
    ]);
    return { total, rows: rows.map((c) => ({ ...this.summary(c), filer: { id: c.user.id, name: c.user.fullName, role: c.user.role }, assignedTo: c.assignedTo ? { id: c.assignedTo.id, name: c.assignedTo.fullName } : null })) };
  }

  private async mustFind(id: string) {
    const c = await this.prisma.complaint.findUnique({ where: { id } });
    if (!c) throw notFound("Support request not found");
    return c;
  }

  async staffGet(staff: Actor, id: string) {
    const c = await this.prisma.complaint.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, fullName: true, role: true, email: true, phone: true, status: true } }, assignedTo: { select: { id: true, fullName: true } },
        appointment: { select: { id: true, startsAt: true, status: true, doctor: { select: { displayName: true } } } },
        messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      },
    });
    if (!c) throw notFound("Support request not found");
    await this.audit.record({ actorId: staff.id, action: "complaint.viewed", entity: "Complaint", entityId: id });
    const authors = await this.prisma.user.findMany({ where: { id: { in: [...new Set(c.messages.map((m) => m.authorId))] } }, select: { id: true, fullName: true } });
    const name = new Map(authors.map((a) => [a.id, a.fullName]));
    return {
      ...this.summary(c),
      filer: { id: c.user.id, name: c.user.fullName, role: c.user.role, email: c.user.email, phone: c.user.phone, status: c.user.status },
      assignedTo: c.assignedTo ? { id: c.assignedTo.id, name: c.assignedTo.fullName } : null,
      appointment: c.appointment ? { id: c.appointment.id, startsAt: c.appointment.startsAt.toISOString(), status: c.appointment.status, doctorName: c.appointment.doctor.displayName } : null,
      messages: c.messages.map((m) => ({
        id: m.id, internal: m.internal, authorRole: m.authorRole, fromFiler: m.authorId === c.userId, authorName: name.get(m.authorId) ?? "Unknown",
        body: openField(m.body, this.key), createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  async staffReply(staff: Actor, id: string, input: { body: string; internal: boolean }) {
    const c = await this.mustFind(id);
    if (c.status === "CLOSED") throw new AppError("CLOSED", 409, "This request is closed.");
    const msg = await this.prisma.$transaction(async (tx) => {
      const m = await tx.complaintMessage.create({ data: { complaintId: id, authorId: staff.id, authorRole: staff.role, body: sealField(input.body, this.key), internal: input.internal } });
      if (!input.internal) await tx.complaint.update({ where: { id }, data: { ...(c.status === "OPEN" && { status: "IN_PROGRESS" }), ...(!c.assignedToId && { assignedToId: staff.id }) } });
      await this.audit.record({ actorId: staff.id, action: input.internal ? "complaint.note_added" : "complaint.replied", entity: "Complaint", entityId: id }, undefined, tx);
      return m;
    });
    if (!input.internal) await this.notifications.notifyUser(c.userId, "complaint_updated", `complaint:${id}:msg:${msg.id}`, { ticket: ticketLabel(c.ticketNo), complaintId: id });
    return this.staffGet(staff, id);
  }

  async staffUpdate(staff: Actor, id: string, patch: { status?: ComplaintStatus; assignToMe?: boolean }) {
    const c = await this.mustFind(id);
    const data: Prisma.ComplaintUpdateInput = {};
    if (patch.assignToMe) data.assignedTo = { connect: { id: staff.id } };
    if (patch.status && patch.status !== c.status) {
      data.status = patch.status;
      data.resolvedAt = patch.status === "RESOLVED" || patch.status === "CLOSED" ? this.clock() : null;
      if (patch.status === "IN_PROGRESS" && !c.assignedToId && !patch.assignToMe) data.assignedTo = { connect: { id: staff.id } };
    }
    await this.prisma.complaint.update({ where: { id }, data });
    if (patch.status && patch.status !== c.status) {
      await this.audit.record({ actorId: staff.id, action: "complaint.status_changed", entity: "Complaint", entityId: id, metadata: { from: c.status, to: patch.status } });
      if (patch.status === "RESOLVED") await this.notifications.notifyUser(c.userId, "complaint_updated", `complaint:${id}:resolved:${this.clock().getTime()}`, { ticket: ticketLabel(c.ticketNo), complaintId: id });
    }
    return this.staffGet(staff, id);
  }
}

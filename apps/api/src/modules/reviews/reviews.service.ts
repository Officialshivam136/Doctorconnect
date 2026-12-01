import { Prisma, type PrismaClient, type Review } from "@prisma/client";
import { AppError, conflict, forbidden, notFound } from "../../platform/errors.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { AuditService } from "../audit/audit.service.js";
import type { OutboxService } from "../outbox/outbox.service.js";

/** A visit can be reviewed for this long after it ended; a review can be edited for this long after it was written. */
export const REVIEW_WINDOW_DAYS = 30;
export const EDIT_WINDOW_DAYS = 7;
const DAY = 86_400_000;

const dto = (r: Pick<Review, "id" | "rating" | "comment" | "status" | "createdAt" | "editedAt">) =>
  ({ id: r.id, rating: r.rating, comment: r.comment, status: r.status, createdAt: r.createdAt.toISOString(), editedAt: r.editedAt?.toISOString() ?? null });

/**
 * Reviews. Only the patient who booked a COMPLETED visit can review it, once. A review is published straight away (the
 * rating is only ever shown as an average of published reviews); moderators can hide it, and a doctor can ask them to
 * look at one. Reviewer identity is never shown to the doctor, the public or the moderators.
 */
export class ReviewsService {
  constructor(
    private prisma: PrismaClient, private appts: AppointmentsService, private audit: AuditService, private outbox: OutboxService,
    private clock: () => Date = () => new Date(),
  ) {}

  // ───────────── Patient ─────────────
  private async patientAppointment(userId: string, appointmentId: string) {
    const { a, v } = await this.appts.participantFor(userId, appointmentId);
    if (v !== "PATIENT") throw notFound("Appointment not found");
    return a;
  }
  private async live(appointmentId: string) {
    const r = await this.prisma.review.findUnique({ where: { appointmentId } });
    return r && !r.deletedAt ? r : null;
  }

  /** The caller's review of this visit (if any) and whether they may write one now. */
  async forAppointment(userId: string, appointmentId: string) {
    const a = await this.patientAppointment(userId, appointmentId);
    const review = await this.live(appointmentId);
    const until = new Date(a.endsAt.getTime() + REVIEW_WINDOW_DAYS * DAY);
    const canReview = !review && a.status === "COMPLETED" && this.clock() <= until;
    const canEdit = !!review && review.status === "PUBLISHED" && this.clock() <= new Date(review.createdAt.getTime() + EDIT_WINDOW_DAYS * DAY);
    return { review: review ? dto(review) : null, canReview, canEdit, reviewableUntil: a.status === "COMPLETED" ? until.toISOString() : null };
  }

  async create(userId: string, appointmentId: string, input: { rating: number; comment?: string }) {
    const a = await this.patientAppointment(userId, appointmentId);
    if (a.status !== "COMPLETED") throw new AppError("NOT_COMPLETED", 409, "You can review a visit once it has been completed.");
    if (this.clock() > new Date(a.endsAt.getTime() + REVIEW_WINDOW_DAYS * DAY)) throw new AppError("REVIEW_WINDOW_CLOSED", 409, `Reviews can be written for ${REVIEW_WINDOW_DAYS} days after the visit.`);
    try {
      const review = await this.prisma.$transaction(async (tx) => {
        const old = await tx.review.findUnique({ where: { appointmentId } });
        if (old && !old.deletedAt) throw conflict("You have already reviewed this visit.", "ALREADY_REVIEWED");
        const data = { rating: input.rating, comment: input.comment || null, status: "PUBLISHED" as const, createdAt: this.clock(), editedAt: null, deletedAt: null, hiddenReason: null, moderatedAt: null, moderatedById: null, reportedAt: null, reportReason: null };
        // A review the patient deleted earlier is reused: the appointment can only ever have one row.
        const row = old
          ? await tx.review.update({ where: { id: old.id }, data })
          : await tx.review.create({ data: { ...data, appointmentId, patientId: a.patient.id, doctorId: a.doctorId } });
        await this.outbox.add(tx, "review.created", appointmentId, { appointmentId, reviewId: row.id, doctorId: a.doctorId });
        await this.audit.record({ actorId: userId, action: "review.created", entity: "Review", entityId: row.id }, undefined, tx);
        return row;
      });
      return dto(review);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw conflict("You have already reviewed this visit.", "ALREADY_REVIEWED");
      throw e;
    }
  }

  async update(userId: string, appointmentId: string, patch: { rating?: number; comment?: string | null }) {
    await this.patientAppointment(userId, appointmentId);
    const r = await this.live(appointmentId);
    if (!r) throw notFound("Review not found");
    if (r.status === "HIDDEN") throw new AppError("REVIEW_HIDDEN", 409, "This review was removed by a moderator and cannot be changed.");
    if (this.clock() > new Date(r.createdAt.getTime() + EDIT_WINDOW_DAYS * DAY)) throw new AppError("EDIT_WINDOW_CLOSED", 409, `A review can be changed for ${EDIT_WINDOW_DAYS} days after it was written.`);
    const row = await this.prisma.review.update({
      where: { id: r.id },
      data: { ...(patch.rating !== undefined && { rating: patch.rating }), ...(patch.comment !== undefined && { comment: patch.comment || null }), editedAt: this.clock(), reportedAt: null, reportReason: null },
    });
    await this.audit.record({ actorId: userId, action: "review.edited", entity: "Review", entityId: r.id });
    return dto(row);
  }

  async remove(userId: string, appointmentId: string) {
    await this.patientAppointment(userId, appointmentId);
    const r = await this.live(appointmentId);
    if (!r) throw notFound("Review not found");
    await this.prisma.review.update({ where: { id: r.id }, data: { deletedAt: this.clock() } }); // soft delete: kept for the audit trail
    await this.audit.record({ actorId: userId, action: "review.deleted", entity: "Review", entityId: r.id });
    return { removed: true };
  }

  // ───────────── Doctor ─────────────
  private async doctorOf(userId: string) {
    const d = await this.prisma.doctor.findFirst({ where: { userId, deletedAt: null }, select: { id: true } });
    if (!d) throw forbidden("Only doctors have reviews");
    return d;
  }

  /** Published reviews of this doctor, with no reviewer identity. */
  async mine(userId: string, q: { skip: number; take: number }) {
    const d = await this.doctorOf(userId);
    const where = { doctorId: d.id, status: "PUBLISHED" as const, deletedAt: null };
    const [rows, total, groups] = await this.prisma.$transaction([
      this.prisma.review.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take, include: { appointment: { select: { startsAt: true } } } }),
      this.prisma.review.count({ where }),
      this.prisma.review.groupBy({ by: ["rating"], where, _count: { _all: true }, orderBy: { rating: "asc" } }),
    ]);
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<number, number>;
    let sum = 0;
    for (const g of groups) { distribution[g.rating] = g._count._all; sum += g.rating * g._count._all; }
    return {
      rows: rows.map((r) => ({ ...dto(r), visitDate: r.appointment.startsAt.toISOString(), reported: !!r.reportedAt })),
      total,
      summary: { count: total, average: total ? Math.round((sum / total) * 10) / 10 : null, distribution },
    };
  }

  async report(userId: string, reviewId: string, reason: string) {
    const d = await this.doctorOf(userId);
    const r = await this.prisma.review.findFirst({ where: { id: reviewId, doctorId: d.id, deletedAt: null } });
    if (!r) throw notFound("Review not found");
    if (r.status !== "PUBLISHED") throw conflict("This review is not published.", "NOT_PUBLISHED");
    if (r.reportedAt) return { reported: true }; // already waiting for a moderator
    await this.prisma.review.update({ where: { id: r.id }, data: { reportedAt: this.clock(), reportReason: reason } });
    await this.audit.record({ actorId: userId, action: "review.reported", entity: "Review", entityId: r.id });
    return { reported: true };
  }

  // ───────────── Moderator ─────────────
  async adminList(q: { status?: "PUBLISHED" | "HIDDEN"; reported?: boolean; skip: number; take: number }) {
    const where: Prisma.ReviewWhereInput = { deletedAt: null, status: q.status ?? { in: ["PUBLISHED", "HIDDEN"] }, ...(q.reported && { reportedAt: { not: null } }) };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.review.findMany({
        where, orderBy: q.reported ? [{ reportedAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take,
        include: { doctor: { select: { id: true, displayName: true } }, appointment: { select: { startsAt: true } } },
      }),
      this.prisma.review.count({ where }),
    ]);
    return {
      rows: rows.map((r) => ({
        ...dto(r), hiddenReason: r.hiddenReason, reportedAt: r.reportedAt?.toISOString() ?? null, reportReason: r.reportReason,
        doctor: { id: r.doctor.id, name: r.doctor.displayName }, visitDate: r.appointment.startsAt.toISOString(),
      })),
      total,
    };
  }

  private async mustFind(id: string) {
    const r = await this.prisma.review.findFirst({ where: { id, deletedAt: null } });
    if (!r) throw notFound("Review not found");
    return r;
  }
  async hide(adminId: string, id: string, reason: string) {
    const r = await this.mustFind(id);
    if (r.status === "HIDDEN") return dto(r);
    const row = await this.prisma.review.update({ where: { id }, data: { status: "HIDDEN", hiddenReason: reason, moderatedAt: this.clock(), moderatedById: adminId } });
    await this.audit.record({ actorId: adminId, action: "review.hidden", entity: "Review", entityId: id, metadata: { reason } });
    return dto(row);
  }
  /** Restores a hidden review, or dismisses a doctor's report on a published one. */
  async publish(adminId: string, id: string) {
    const r = await this.mustFind(id);
    const row = await this.prisma.review.update({ where: { id }, data: { status: "PUBLISHED", hiddenReason: null, reportedAt: null, reportReason: null, moderatedAt: this.clock(), moderatedById: adminId } });
    await this.audit.record({ actorId: adminId, action: r.status === "HIDDEN" ? "review.restored" : "review.report_dismissed", entity: "Review", entityId: id });
    return dto(row);
  }
}

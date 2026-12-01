import type { Prisma, PrismaClient, Role, UserStatus } from "@prisma/client";
import { z } from "zod";
import { AppError, notFound } from "../../platform/errors.js";
import type { AuditService } from "../audit/audit.service.js";
import { isDemoAccount } from "../../demo/accounts.js";

const ROLES = ["PATIENT", "DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN", "RECEPTIONIST", "SUPPORT_AGENT", "PLATFORM_ADMIN"] as const;
export const adminUsersQuerySchema = z.object({
  q: z.string().trim().min(2).max(100).optional(),
  role: z.enum(ROLES).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED", "PENDING_VERIFICATION"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
export const suspendUserSchema = z.object({ reason: z.string().trim().min(5).max(300) }).strict();

const LIVE: Prisma.AppointmentWhereInput["status"] = { in: ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"] };

/**
 * Account administration for operators. Support agents can look people up; only platform admins can suspend or reinstate.
 * It shows who someone is and what state their account is in, never health information (no visit reasons, notes or records).
 */
export class AdminUsersService {
  constructor(private prisma: PrismaClient, private audit: AuditService, private clock: () => Date = () => new Date(), private demoMode = false) {}

  async list(q: { q?: string; role?: Role; status?: UserStatus; skip: number; take: number }) {
    const where: Prisma.UserWhereInput = {
      deletedAt: null, ...(q.role && { role: q.role }), ...(q.status && { status: q.status }),
      ...(q.q && { OR: [{ fullName: { contains: q.q, mode: "insensitive" } }, { email: { contains: q.q, mode: "insensitive" } }, { phone: { contains: q.q } }] }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take, select: { id: true, fullName: true, email: true, phone: true, role: true, status: true, createdAt: true, lastLoginAt: true } }),
      this.prisma.user.count({ where }),
    ]);
    return { total, rows: rows.map((u) => ({ ...u, createdAt: u.createdAt.toISOString(), lastLoginAt: u.lastLoginAt?.toISOString() ?? null })) };
  }

  private async upcoming(userId: string) {
    const now = this.clock();
    const [asPatient, asDoctor] = await Promise.all([
      this.prisma.appointment.count({ where: { patient: { userId }, status: LIVE, startsAt: { gt: now } } }),
      this.prisma.appointment.count({ where: { doctor: { userId }, status: LIVE, startsAt: { gt: now } } }),
    ]);
    return { asPatient, asDoctor };
  }

  async get(staffId: string, id: string) {
    const u = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      include: {
        doctor: { select: { id: true, displayName: true, verificationStatus: true, publiclyBookable: true } },
        memberships: { select: { role: true, organization: { select: { id: true, name: true, verificationStatus: true } } } },
      },
    });
    if (!u) throw notFound("User not found");
    await this.audit.record({ actorId: staffId, action: "user.viewed", entity: "User", entityId: id });
    const [upcoming, appointments, complaints, suspension] = await Promise.all([
      this.upcoming(id),
      this.prisma.appointment.count({ where: { OR: [{ patient: { userId: id } }, { doctor: { userId: id } }] } }),
      this.prisma.complaint.count({ where: { userId: id } }),
      u.status === "SUSPENDED" ? this.suspensionOf(id) : null,
    ]);
    return {
      id: u.id, fullName: u.fullName, email: u.email, phone: u.phone, role: u.role, status: u.status, mfaEnabled: u.mfaEnabled, locale: u.locale,
      createdAt: u.createdAt.toISOString(), lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      doctor: u.doctor, organizations: u.memberships.map((m) => ({ id: m.organization.id, name: m.organization.name, verificationStatus: m.organization.verificationStatus, memberRole: m.role })),
      counts: { appointments, upcomingAsPatient: upcoming.asPatient, upcomingAsDoctor: upcoming.asDoctor, supportRequests: complaints },
      suspension,
    };
  }

  private async lastSuspension(id: string) {
    return this.prisma.auditLog.findFirst({ where: { entity: "User", entityId: id, action: "user.suspended" }, orderBy: { createdAt: "desc" } });
  }
  private async suspensionOf(id: string) {
    const log = await this.lastSuspension(id);
    if (!log) return null;
    const by = log.actorId ? await this.prisma.user.findUnique({ where: { id: log.actorId }, select: { fullName: true } }) : null;
    return { reason: (log.metadata as { reason?: string } | null)?.reason ?? null, at: log.createdAt.toISOString(), by: by?.fullName ?? null };
  }

  /**
   * Blocks the account at once: every session is revoked, a doctor disappears from search. It never cancels appointments
   * (that stays a person's decision), so the response says how many are still booked.
   */
  async suspend(adminId: string, id: string, reason: string) {
    if (id === adminId) throw new AppError("CANNOT_SUSPEND_SELF", 409, "You cannot suspend your own account.");
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true, role: true, status: true } });
    if (!u) throw notFound("User not found");
    if (this.demoMode && isDemoAccount((await this.prisma.user.findUnique({ where: { id }, select: { email: true } }))?.email)) throw new AppError("DEMO_READ_ONLY", 403, "The shared demo accounts cannot be suspended.");
    if (u.role === "PLATFORM_ADMIN") throw new AppError("CANNOT_SUSPEND_ADMIN", 409, "Platform admin accounts cannot be suspended here.");
    if (u.status === "SUSPENDED") throw new AppError("ALREADY_SUSPENDED", 409, "This account is already suspended.");
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.user.updateMany({ where: { id, status: u.status }, data: { status: "SUSPENDED" } });
      if (res.count === 0) throw new AppError("STATE_CHANGED", 409, "This account was just changed by someone else. Refresh and try again.");
      await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: this.clock() } });
      await tx.doctor.updateMany({ where: { userId: id }, data: { publiclyBookable: false } });
      await this.audit.record({ actorId: adminId, action: "user.suspended", entity: "User", entityId: id, metadata: { reason, from: u.status, role: u.role } }, undefined, tx);
    });
    return { id, status: "SUSPENDED" as const, upcoming: await this.upcoming(id) };
  }

  async reinstate(adminId: string, id: string) {
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, select: { id: true, status: true } });
    if (!u) throw notFound("User not found");
    if (u.status !== "SUSPENDED") throw new AppError("NOT_SUSPENDED", 409, "This account is not suspended.");
    const from = ((await this.lastSuspension(id))?.metadata as { from?: string } | null)?.from;
    const status: UserStatus = from === "PENDING_VERIFICATION" ? "PENDING_VERIFICATION" : "ACTIVE"; // never skips email verification by being suspended once
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { status } });
      // A doctor returns to search only if they are still verified; anything else needs the normal review.
      await tx.doctor.updateMany({ where: { userId: id, verificationStatus: "VERIFIED", deletedAt: null }, data: { publiclyBookable: true } });
      await this.audit.record({ actorId: adminId, action: "user.reinstated", entity: "User", entityId: id, metadata: { status } }, undefined, tx);
    });
    return { id, status };
  }
}

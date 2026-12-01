import type { MemberRole, OrganizationType, VerificationStatus } from "@prisma/client";
import type { Db } from "../../platform/db.js";

/** Tenant isolation: every read/write below is keyed by organizationId (or by a membership of the caller). */
export class OrganizationsRepository {
  constructor(private db: Db) {}

  createWithOwner(type: OrganizationType, name: string, ownerUserId: string, db: Db = this.db) {
    return db.organization.create({
      data: { type, name, members: { create: { userId: ownerUserId, role: "OWNER" } } },
    });
  }
  membership(userId: string, organizationId: string, db: Db = this.db) {
    return db.organizationMember.findFirst({
      where: { userId, organizationId, organization: { deletedAt: null } },
      include: { organization: true },
    });
  }
  forUser(userId: string) {
    return this.db.organizationMember.findMany({
      where: { userId, organization: { deletedAt: null } },
      include: { organization: true },
      orderBy: { createdAt: "asc" },
    });
  }
  findById(id: string, db: Db = this.db) {
    return db.organization.findFirst({ where: { id, deletedAt: null } });
  }
  rename(id: string, name: string) {
    return this.db.organization.update({ where: { id }, data: { name } });
  }
  setStatus(id: string, status: VerificationStatus, db: Db = this.db) {
    return db.organization.update({ where: { id }, data: { verificationStatus: status } });
  }

  members(organizationId: string) {
    return this.db.organizationMember.findMany({
      where: { organizationId },
      include: { user: { select: { id: true, fullName: true, email: true, role: true } } },
      orderBy: { createdAt: "asc" },
    });
  }
  memberById(organizationId: string, userId: string, db: Db = this.db) {
    return db.organizationMember.findFirst({ where: { organizationId, userId } });
  }
  addMember(organizationId: string, userId: string, role: MemberRole, db: Db = this.db) {
    return db.organizationMember.create({ data: { organizationId, userId, role } });
  }
  removeMember(organizationId: string, userId: string, db: Db = this.db) {
    return db.organizationMember.deleteMany({ where: { organizationId, userId } });
  }

  // Invites
  revokePendingInvites(organizationId: string, email: string, db: Db = this.db) {
    return db.organizationInvite.updateMany({ where: { organizationId, email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
  }
  createInvite(data: { organizationId: string; clinicId?: string; email: string; role: MemberRole; tokenHash: string; invitedById: string; expiresAt: Date }, db: Db = this.db) {
    return db.organizationInvite.create({ data });
  }
  pendingInvites(organizationId: string) {
    return this.db.organizationInvite.findMany({
      where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, clinicId: true, expiresAt: true, createdAt: true }, // never the token hash
      orderBy: { createdAt: "desc" },
    });
  }
  inviteByHash(tokenHash: string, db: Db = this.db) {
    return db.organizationInvite.findUnique({ where: { tokenHash }, include: { organization: true } });
  }
  invite(organizationId: string, id: string) {
    return this.db.organizationInvite.findFirst({ where: { id, organizationId } });
  }
  markAccepted(id: string, db: Db = this.db) {
    return db.organizationInvite.updateMany({ where: { id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date() } });
  }
  revokeInvite(id: string) {
    return this.db.organizationInvite.update({ where: { id }, data: { revokedAt: new Date() } });
  }

  // Doctors linked through this organization's clinics
  doctors(organizationId: string) {
    return this.db.doctorClinic.findMany({
      where: { active: true, clinic: { organizationId, deletedAt: null } },
      select: {
        clinic: { select: { id: true, name: true } },
        doctor: { select: { id: true, displayName: true, verificationStatus: true, publiclyBookable: true, yearsExperience: true } },
      },
    });
  }
  doctorIdsOfClinic(clinicId: string, db: Db = this.db) {
    return db.doctorClinic.findMany({ where: { clinicId, active: true }, select: { doctorId: true } });
  }
  clinicIdsOfOrg(organizationId: string, db: Db = this.db) {
    return db.clinic.findMany({ where: { organizationId, deletedAt: null }, select: { id: true } });
  }

  addHistory(organizationId: string, status: VerificationStatus, reviewerId: string | undefined, notes: string | undefined, db: Db = this.db) {
    return db.organizationVerification.create({ data: { organizationId, status, reviewerId, notes } });
  }
  history(organizationId: string) {
    return this.db.organizationVerification.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" } });
  }
  /** Serializes concurrent reviews of one organization: the second reviewer waits, then sees the new status. */
  async lock(organizationId: string, db: Db) {
    await db.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE`;
  }

  /** Appointments that would be orphaned by removing a branch / detaching a doctor. */
  upcomingAppointments(where: { clinicIds?: string[]; clinicId?: string; doctorId?: string }, db: Db = this.db) {
    return db.appointment.count({
      where: {
        ...(where.clinicId && { clinicId: where.clinicId }),
        ...(where.clinicIds && { clinicId: { in: where.clinicIds } }),
        ...(where.doctorId && { doctorId: where.doctorId }),
        startsAt: { gte: new Date() },
        status: { in: ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"] },
      },
    });
  }
}

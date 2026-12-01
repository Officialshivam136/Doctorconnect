import type { VerificationStatus } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

/** Read-model for the admin review queues. Mutations go through DoctorsService / OrganizationsService. */
export class VerificationRepository {
  constructor(private db: PrismaClient) {}

  private statusFilter(status?: VerificationStatus) {
    return status ? { verificationStatus: status } : { verificationStatus: { in: ["SUBMITTED", "UNDER_REVIEW"] as VerificationStatus[] } };
  }

  async doctorQueue(status: VerificationStatus | undefined, skip: number, take: number) {
    const where = { deletedAt: null, ...this.statusFilter(status) };
    const [rows, total] = await this.db.$transaction([
      this.db.doctor.findMany({
        where, skip, take, orderBy: { updatedAt: "asc" }, // oldest waiting first
        select: { id: true, displayName: true, verificationStatus: true, updatedAt: true, _count: { select: { credentials: true } } },
      }),
      this.db.doctor.count({ where }),
    ]);
    return { rows, total };
  }

  async organizationQueue(status: VerificationStatus | undefined, skip: number, take: number) {
    const where = { deletedAt: null, ...this.statusFilter(status) };
    const [rows, total] = await this.db.$transaction([
      this.db.organization.findMany({
        where, skip, take, orderBy: { updatedAt: "asc" },
        select: { id: true, name: true, type: true, verificationStatus: true, updatedAt: true, _count: { select: { clinics: true } } },
      }),
      this.db.organization.count({ where }),
    ]);
    return { rows, total };
  }
}

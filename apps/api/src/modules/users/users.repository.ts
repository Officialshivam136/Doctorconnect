import type { Prisma, PrismaClient } from "@prisma/client";

export class UsersRepository {
  constructor(private prisma: PrismaClient) {}
  findById(id: string) {
    return this.prisma.user.findFirst({ where: { id, deletedAt: null } });
  }
  update(id: string, data: { fullName?: string; locale?: string }) {
    return this.prisma.user.update({ where: { id }, data });
  }

  patientByUser(userId: string) {
    return this.prisma.patient.findUnique({ where: { userId } });
  }
  dependents(patientId: string) {
    return this.prisma.patientDependent.findMany({ where: { patientId, deletedAt: null }, orderBy: { createdAt: "asc" } });
  }
  dependent(patientId: string, id: string) {
    return this.prisma.patientDependent.findFirst({ where: { id, patientId, deletedAt: null } });
  }
  countDependents(patientId: string) {
    return this.prisma.patientDependent.count({ where: { patientId, deletedAt: null } });
  }
  createDependent(data: Prisma.PatientDependentUncheckedCreateInput) {
    return this.prisma.patientDependent.create({ data });
  }
  updateDependent(id: string, data: Prisma.PatientDependentUpdateInput) {
    return this.prisma.patientDependent.update({ where: { id }, data });
  }
  activeAppointmentsFor(dependentId: string) {
    return this.prisma.appointment.count({ where: { dependentId, status: { in: ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"] } } });
  }
}

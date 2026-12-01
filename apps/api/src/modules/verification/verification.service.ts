import type { PrismaClient, VerificationStatus } from "@prisma/client";
import type { Request } from "express";
import { notFound } from "../../platform/errors.js";
import type { ReviewAction } from "../../platform/verification-state.js";
import type { AuditService } from "../audit/audit.service.js";
import type { DoctorsService } from "../doctors/doctors.service.js";
import type { OrganizationsService } from "../organizations/organizations.service.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { VerificationRepository } from "./verification.repository.js";

export class VerificationService {
  constructor(
    private prisma: PrismaClient,
    private repo: VerificationRepository,
    private doctors: DoctorsService,
    private orgs: OrganizationsService,
    private appointments: AppointmentsService,
    private audit: AuditService,
  ) {}

  queue(type: "doctor" | "organization", status: VerificationStatus | undefined, skip: number, take: number) {
    return type === "doctor" ? this.repo.doctorQueue(status, skip, take) : this.repo.organizationQueue(status, skip, take);
  }

  /** Full review packet. Opening credential documents is itself an audited event. */
  async doctorDetail(adminId: string, doctorId: string, req: Request) {
    const doctor = await this.doctors.fullById(doctorId);
    if (!doctor) throw notFound("Doctor not found");
    const credentials = await this.doctors.credentialsForReview(doctorId);
    await this.audit.record({ actorId: adminId, action: "credential.viewed", entity: "Doctor", entityId: doctorId, metadata: { count: credentials.length } }, req);
    return { doctor, credentials, history: await this.doctors.historyFor(doctorId) };
  }

  organizationDetail(orgId: string) {
    return this.orgs.detailForAdmin(orgId);
  }

  /** Status change, bookability recompute and audit entry commit together or not at all. */
  async reviewDoctor(adminId: string, doctorId: string, action: ReviewAction, notes: string | undefined, req: Request) {
    const t = await this.prisma.$transaction(async (tx) => {
      const r = await this.doctors.applyReview(doctorId, action, adminId, notes, tx);
      await this.audit.record({ actorId: adminId, action: `doctor.${action}`, entity: "Doctor", entityId: doctorId, metadata: { ...r, notes } }, req, tx);
      return r;
    });
    // Suspending never silently cancels bookings; surface how many are affected so the admin can act on them.
    const affectedAppointments = action === "suspend" ? await this.appointments.countUpcomingForDoctor(doctorId) : undefined;
    return { ...t, doctor: await this.doctors.fullById(doctorId), ...(affectedAppointments !== undefined && { affectedAppointments }) };
  }

  async reviewOrganization(adminId: string, orgId: string, action: ReviewAction, notes: string | undefined, req: Request) {
    const t = await this.prisma.$transaction(async (tx) => {
      const r = await this.orgs.applyReview(orgId, action, adminId, notes, tx);
      await this.audit.record({ actorId: adminId, action: `org.${action}`, entity: "Organization", entityId: orgId, metadata: { ...r, notes } }, req, tx);
      return r;
    });
    const affectedAppointments = action === "suspend" ? await this.appointments.countUpcomingForOrganization(orgId) : undefined;
    return { ...t, organization: await this.orgs.detailForAdmin(orgId), ...(affectedAppointments !== undefined && { affectedAppointments }) };
  }
}

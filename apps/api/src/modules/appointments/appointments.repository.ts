import type { Prisma } from "@prisma/client";
import type { Db } from "../../platform/db.js";
import { ACTIVE_STATUSES } from "./state-machine.js";

export const INCLUDE = {
  doctor: { select: { id: true, displayName: true, userId: true, bookingMode: true } },
  clinic: true,
  patient: { select: { id: true, userId: true, user: { select: { fullName: true } } } },
  dependent: { select: { id: true, fullName: true, relationship: true } },
  reservation: { select: { id: true, status: true, holdExpiresAt: true } },
  rescheduleProposals: { where: { status: "PENDING" }, take: 1 },
} satisfies Prisma.AppointmentInclude;
export type Appt = Prisma.AppointmentGetPayload<{ include: typeof INCLUDE }>;

export class AppointmentsRepository {
  constructor(private db: Db) {}

  full(id: string, db: Db = this.db) {
    return db.appointment.findUnique({ where: { id }, include: INCLUDE });
  }
  async list(where: Prisma.AppointmentWhereInput, skip: number, take: number) {
    const db = this.db as import("@prisma/client").PrismaClient;
    const [rows, total] = await db.$transaction([
      db.appointment.findMany({ where, include: INCLUDE, orderBy: [{ startsAt: "desc" }, { id: "asc" }], skip, take }),
      db.appointment.count({ where }),
    ]);
    return { rows, total };
  }

  /** Confirmed appointments starting in (from, to], for reminder jobs. Oldest first. */
  confirmedStartingBetween(from: Date, to: Date, take: number, db: Db = this.db) {
    return db.appointment.findMany({
      where: { status: "CONFIRMED", startsAt: { gt: from, lte: to } },
      select: { id: true, startsAt: true, createdAt: true, patient: { select: { userId: true } } },
      orderBy: { startsAt: "asc" }, take,
    });
  }

  patientByUser(userId: string, db: Db = this.db) {
    return db.patient.findUnique({ where: { userId } });
  }
  dependentOf(patientId: string, id: string, db: Db = this.db) {
    return db.patientDependent.findFirst({ where: { id, patientId, deletedAt: null } });
  }
  countPatientHolds(patientId: string, status: "PENDING_PAYMENT" | "PENDING_APPROVAL", db: Db = this.db) {
    return db.appointment.count({ where: { patientId, status } });
  }

  dueHolds(now: Date, take: number, db: Db = this.db) {
    return db.slotReservation.findMany({
      where: { status: "HELD", holdExpiresAt: { lte: now } },
      select: { id: true, doctorId: true },
      orderBy: { holdExpiresAt: "asc" },
      take,
    });
  }
  dueHoldsForDoctor(doctorId: string, now: Date, db: Db) {
    return db.slotReservation.findMany({
      where: { doctorId, status: "HELD", holdExpiresAt: { lte: now } },
      include: { appointment: { select: { id: true, status: true } } },
      take: 100,
    });
  }
  /** Any live reservation that overlaps [start, end) for the doctor (CONFIRMED, or HELD and not expired). */
  liveReservationOverlap(doctorId: string, start: Date, end: Date, now: Date, db: Db) {
    return db.slotReservation.findFirst({
      where: {
        doctorId, startsAt: { lt: end }, endsAt: { gt: start },
        OR: [{ status: "CONFIRMED" }, { status: "HELD", OR: [{ holdExpiresAt: null }, { holdExpiresAt: { gt: now } }] }],
      },
    });
  }

  activeOverlapping(doctorId: string, start: Date, end: Date, db: Db) {
    return db.appointment.findMany({
      where: { doctorId, status: { in: ACTIVE_STATUSES }, startsAt: { lt: end }, endsAt: { gt: start } },
      include: INCLUDE,
    });
  }
  countUpcoming(where: { doctorId?: string; clinicIds?: string[] }, db: Db = this.db) {
    return db.appointment.count({
      where: {
        ...(where.doctorId && { doctorId: where.doctorId }),
        ...(where.clinicIds && { clinicId: { in: where.clinicIds } }),
        status: { in: ACTIVE_STATUSES }, startsAt: { gte: new Date() },
      },
    });
  }
  clinicIdsOfOrg(organizationId: string) {
    return this.db.clinic.findMany({ where: { organizationId, deletedAt: null }, select: { id: true } });
  }
}

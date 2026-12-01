import type { Db } from "../../platform/db.js";

export class AvailabilityRepository {
  constructor(private db: Db) {}

  activeRules(doctorId: string, clinicIds: string[], db: Db = this.db) {
    return db.availabilityRule.findMany({ where: { doctorId, active: true, clinicId: { in: clinicIds } } });
  }
  rulesForDoctor(doctorId: string, db: Db = this.db) {
    return db.availabilityRule.findMany({ where: { doctorId }, orderBy: [{ weekday: "asc" }, { startMinute: "asc" }] });
  }
  rule(id: string, db: Db = this.db) {
    return db.availabilityRule.findUnique({ where: { id }, include: { doctorClinic: { include: { clinic: true } } } });
  }
  doctorClinic(doctorId: string, clinicId: string, db: Db = this.db) {
    return db.doctorClinic.findFirst({ where: { doctorId, clinicId, active: true, clinic: { deletedAt: null } }, include: { clinic: true } });
  }
  createRule(data: { doctorId: string; clinicId: string; weekday: number; startMinute: number; endMinute: number; slotMinutes: number; mode: "IN_PERSON" | "ONLINE" }, db: Db = this.db) {
    return db.availabilityRule.create({ data });
  }
  updateRule(id: string, data: object, db: Db = this.db) {
    return db.availabilityRule.update({ where: { id }, data });
  }
  deleteRule(id: string, db: Db = this.db) {
    return db.availabilityRule.delete({ where: { id } });
  }

  exceptions(doctorId: string, from: Date, to: Date, db: Db = this.db) {
    return db.availabilityException.findMany({ where: { doctorId, startsAt: { lt: to }, endsAt: { gt: from } }, orderBy: { startsAt: "asc" } });
  }
  futureExceptions(doctorId: string) {
    return this.db.availabilityException.findMany({ where: { doctorId, endsAt: { gt: new Date() } }, orderBy: { startsAt: "asc" } });
  }
  createException(data: { doctorId: string; startsAt: Date; endsAt: Date; reason?: string }, db: Db = this.db) {
    return db.availabilityException.create({ data });
  }
  exception(id: string, db: Db = this.db) {
    return db.availabilityException.findUnique({ where: { id } });
  }
  deleteException(id: string, db: Db = this.db) {
    return db.availabilityException.delete({ where: { id } });
  }

  reservations(doctorId: string, from: Date, to: Date, db: Db = this.db) {
    return db.slotReservation.findMany({
      where: { doctorId, status: { in: ["HELD", "CONFIRMED"] }, startsAt: { lt: to }, endsAt: { gt: from } },
      select: { startsAt: true, endsAt: true, status: true, holdExpiresAt: true },
    });
  }
}

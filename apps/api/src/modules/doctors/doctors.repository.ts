import type { Db } from "../../platform/db.js";

export class DoctorsRepository {
  constructor(private db: Db) {}

  findByUserId(userId: string, db: Db = this.db) {
    return db.doctor.findFirst({ where: { userId, deletedAt: null } });
  }
  findById(id: string, db: Db = this.db) {
    return db.doctor.findFirst({ where: { id, deletedAt: null } });
  }
  full(id: string, db: Db = this.db) {
    return db.doctor.findFirst({
      where: { id, deletedAt: null },
      include: {
        specializations: { include: { specialization: true } },
        clinics: { where: { active: true }, include: { clinic: true } },
        user: { select: { email: true, phone: true } },
      },
    });
  }
  specializationsBySlug(slugs: string[]) {
    return this.db.specialization.findMany({ where: { slug: { in: slugs }, active: true } });
  }
  listSpecializations() {
    return this.db.specialization.findMany({ where: { active: true }, orderBy: { nameEn: "asc" } });
  }
  credentials(doctorId: string) {
    return this.db.doctorCredential.findMany({ where: { doctorId }, orderBy: { createdAt: "asc" } });
  }
  credentialById(doctorId: string, id: string) {
    return this.db.doctorCredential.findFirst({ where: { id, doctorId } });
  }
  history(doctorId: string) {
    return this.db.doctorVerification.findMany({ where: { doctorId }, orderBy: { createdAt: "desc" } });
  }

  /** Active links with the clinic and (if any) its organization: the inputs to the bookability rule. */
  linksForBookability(doctorId: string, db: Db = this.db) {
    return db.doctorClinic.findMany({
      where: { doctorId, active: true },
      include: { clinic: { include: { organization: true } } },
    });
  }
  doctorIdsForOrg(organizationId: string, db: Db = this.db) {
    return db.doctorClinic.findMany({
      where: { clinic: { organizationId } },
      select: { doctorId: true },
      distinct: ["doctorId"],
    });
  }
}

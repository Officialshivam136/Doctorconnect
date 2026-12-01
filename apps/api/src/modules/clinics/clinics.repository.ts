import type { Db } from "../../platform/db.js";
import type { ClinicInput } from "./clinics.validators.js";

/** Every org-scoped query includes organizationId: tenant isolation is enforced at the query level. */
export class ClinicsRepository {
  constructor(private db: Db) {}

  create(data: ClinicInput & { organizationId: string | null }, db: Db = this.db) {
    return db.clinic.create({ data });
  }
  listForOrg(organizationId: string) {
    return this.db.clinic.findMany({ where: { organizationId, deletedAt: null }, orderBy: { createdAt: "asc" } });
  }
  findInOrg(organizationId: string, id: string, db: Db = this.db) {
    return db.clinic.findFirst({ where: { id, organizationId, deletedAt: null } });
  }
  countForOrg(organizationId: string, db: Db = this.db) {
    return db.clinic.count({ where: { organizationId, deletedAt: null } });
  }
  update(id: string, data: Partial<ClinicInput>, db: Db = this.db) {
    return db.clinic.update({ where: { id }, data });
  }
  softDelete(id: string, db: Db = this.db) {
    return db.clinic.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}

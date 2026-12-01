import type { Db } from "../../platform/db.js";
import { notFound } from "../../platform/errors.js";
import type { ClinicsRepository } from "./clinics.repository.js";
import type { ClinicInput } from "./clinics.validators.js";

/** Clinic/branch persistence rules. Authorization (who may call these) is decided by the calling module. */
export class ClinicsService {
  constructor(private repo: ClinicsRepository) {}

  createForOrg(organizationId: string, input: ClinicInput, db?: Db) {
    return this.repo.create({ ...input, organizationId }, db);
  }
  createIndependent(input: ClinicInput, db?: Db) {
    return this.repo.create({ ...input, organizationId: null }, db);
  }
  listForOrg(organizationId: string) {
    return this.repo.listForOrg(organizationId);
  }
  countForOrg(organizationId: string, db?: Db) {
    return this.repo.countForOrg(organizationId, db);
  }
  async getInOrg(organizationId: string, clinicId: string, db?: Db) {
    const c = await this.repo.findInOrg(organizationId, clinicId, db);
    if (!c) throw notFound("Clinic not found");
    return c;
  }
  async updateInOrg(organizationId: string, clinicId: string, patch: Partial<ClinicInput>) {
    await this.getInOrg(organizationId, clinicId);
    return this.repo.update(clinicId, patch);
  }
  async removeInOrg(organizationId: string, clinicId: string, db?: Db) {
    await this.getInOrg(organizationId, clinicId, db);
    await this.repo.softDelete(clinicId, db);
  }
}

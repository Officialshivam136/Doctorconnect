import type { PatientDependent } from "@prisma/client";
import { AppError, forbidden, notFound } from "../../platform/errors.js";
import { toPublicUser } from "../auth/auth.service.js";
import type { AuditService } from "../audit/audit.service.js";
import type { UsersRepository } from "./users.repository.js";
import type { DependentInput } from "./users.validators.js";

const MAX_DEPENDENTS = 10;
const dto = (d: PatientDependent) => ({ id: d.id, fullName: d.fullName, relationship: d.relationship, dob: d.dob?.toISOString().slice(0, 10) ?? null, gender: d.gender });

export class UsersService {
  constructor(private repo: UsersRepository, private audit?: AuditService) {}
  async me(userId: string) {
    const u = await this.repo.findById(userId);
    if (!u) throw notFound("User not found");
    return toPublicUser(u);
  }
  async updateMe(userId: string, patch: { fullName?: string; locale?: string }) {
    await this.me(userId);
    return toPublicUser(await this.repo.update(userId, patch));
  }

  // ───────────── Family members (patients only; each belongs to exactly one patient) ─────────────
  private async patientOf(userId: string) {
    const p = await this.repo.patientByUser(userId);
    if (!p) throw forbidden("Only patients can manage family members");
    return p;
  }
  async listDependents(userId: string) {
    return (await this.repo.dependents((await this.patientOf(userId)).id)).map(dto);
  }
  async addDependent(userId: string, input: DependentInput) {
    const p = await this.patientOf(userId);
    if ((await this.repo.countDependents(p.id)) >= MAX_DEPENDENTS) throw new AppError("TOO_MANY_DEPENDENTS", 409, `You can add up to ${MAX_DEPENDENTS} family members.`);
    const d = await this.repo.createDependent({ patientId: p.id, fullName: input.fullName, relationship: input.relationship, gender: input.gender, dob: input.dob ? new Date(`${input.dob}T00:00:00Z`) : undefined });
    await this.audit?.record({ actorId: userId, action: "dependent.created", entity: "PatientDependent", entityId: d.id });
    return dto(d);
  }
  async updateDependent(userId: string, id: string, patch: Partial<DependentInput>) {
    const p = await this.patientOf(userId);
    if (!(await this.repo.dependent(p.id, id))) throw notFound("Family member not found"); // another patient's id looks identical to a missing one
    const d = await this.repo.updateDependent(id, { ...patch, dob: patch.dob ? new Date(`${patch.dob}T00:00:00Z`) : undefined });
    await this.audit?.record({ actorId: userId, action: "dependent.updated", entity: "PatientDependent", entityId: id });
    return dto(d);
  }
  async removeDependent(userId: string, id: string) {
    const p = await this.patientOf(userId);
    if (!(await this.repo.dependent(p.id, id))) throw notFound("Family member not found");
    if (await this.repo.activeAppointmentsFor(id)) throw new AppError("HAS_UPCOMING_APPOINTMENTS", 409, "This family member has upcoming appointments. Cancel them first.");
    await this.repo.updateDependent(id, { deletedAt: new Date() }); // soft delete: past appointments keep their record
    await this.audit?.record({ actorId: userId, action: "dependent.removed", entity: "PatientDependent", entityId: id });
  }
}

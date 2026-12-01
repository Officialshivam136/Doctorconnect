import type { MemberRole, PrismaClient, Role } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { AppError, conflict, forbidden, notFound } from "../../platform/errors.js";
import type { Db } from "../../platform/db.js";
import { assertSubmittable, targetFor, type ReviewAction } from "../../platform/verification-state.js";
import type { InviteSender } from "../../adapters/notify.js";
import type { AuditService } from "../audit/audit.service.js";
import { hashPassword, sha256 } from "../auth/crypto.js";
import type { ClinicsService } from "../clinics/clinics.service.js";
import type { ClinicInput } from "../clinics/clinics.validators.js";
import type { DoctorsService } from "../doctors/doctors.service.js";
import type { OrganizationsRepository } from "./organizations.repository.js";

const MANAGERS: MemberRole[] = ["OWNER", "ADMIN"];
const INVITE_TTL_MS = 7 * 86_400_000;
const ADMIN_ROLE_FOR = { CLINIC: "CLINIC_ADMIN", HOSPITAL: "HOSPITAL_ADMIN" } as const;
const UPCOMING = (n: number) =>
  new AppError("HAS_UPCOMING_APPOINTMENTS", 409, `${n} upcoming appointment(s) must be cancelled or moved first`, { upcoming: n });
const INVALID_INVITE = () => new AppError("INVALID_INVITE", 400, "This invitation is invalid or has expired");

export class OrganizationsService {
  constructor(
    private prisma: PrismaClient,
    private repo: OrganizationsRepository,
    private clinics: ClinicsService,
    private doctors: DoctorsService,
    private invites: InviteSender,
    private audit: AuditService,
  ) {}

  // ───────────── Access control (tenant isolation) ─────────────
  /**
   * Resolves the caller's membership of this organization. Non-members get 404 (not 403) so the existence of
   * other tenants' organizations and resources is never revealed. Members lacking the role get 403.
   */
  private async requireMember(userId: string, organizationId: string, roles?: MemberRole[]) {
    const m = await this.repo.membership(userId, organizationId);
    if (!m) throw notFound("Organization not found");
    if (roles && !roles.includes(m.role)) throw forbidden("You do not have permission to manage this organization");
    return m;
  }

  /** The caller's role in an organization, or null. Used by other modules to authorize staff actions. */
  async staffRole(userId: string, organizationId: string, db?: Db): Promise<MemberRole | null> {
    return (await this.repo.membership(userId, organizationId, db))?.role ?? null;
  }

  // ───────────── Organization ─────────────
  async create(actor: { id: string; role: Role }, name: string) {
    const type = actor.role === "CLINIC_ADMIN" ? "CLINIC" : actor.role === "HOSPITAL_ADMIN" ? "HOSPITAL" : null;
    if (!type) throw forbidden("Only clinic or hospital administrators can register an organization");
    const org = await this.repo.createWithOwner(type, name, actor.id);
    await this.audit.record({ actorId: actor.id, action: "org.created", entity: "Organization", entityId: org.id });
    return org;
  }

  async mine(userId: string) {
    return (await this.repo.forUser(userId)).map((m) => ({ ...m.organization, memberRole: m.role }));
  }

  async get(userId: string, organizationId: string) {
    const m = await this.requireMember(userId, organizationId);
    return { ...m.organization, memberRole: m.role };
  }

  async rename(userId: string, organizationId: string, name: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    const org = await this.repo.rename(organizationId, name);
    await this.audit.record({ actorId: userId, action: "org.renamed", entity: "Organization", entityId: organizationId });
    return org;
  }

  async submit(userId: string, organizationId: string) {
    const m = await this.requireMember(userId, organizationId, MANAGERS);
    assertSubmittable(m.organization.verificationStatus);
    if ((await this.clinics.countForOrg(organizationId)) === 0) {
      throw new AppError("ORG_INCOMPLETE", 422, "Add at least one branch before submitting", { missing: ["branch"] });
    }
    const org = await this.prisma.$transaction(async (tx) => {
      const o = await this.repo.setStatus(organizationId, "SUBMITTED", tx);
      await this.repo.addHistory(organizationId, "SUBMITTED", userId, "Submitted for verification", tx);
      return o;
    });
    await this.audit.record({ actorId: userId, action: "org.submitted", entity: "Organization", entityId: organizationId });
    return org;
  }

  /** Admin review step, run inside the caller's transaction. Re-evaluates every doctor of this organization. */
  async applyReview(organizationId: string, action: ReviewAction, reviewerId: string, notes: string | undefined, tx: Db) {
    await this.repo.lock(organizationId, tx); // concurrent reviewers are serialized; the loser sees the new status
    const org = await this.repo.findById(organizationId, tx);
    if (!org) throw notFound("Organization not found");
    const to = targetFor(action, org.verificationStatus);
    await this.repo.setStatus(organizationId, to, tx);
    await this.repo.addHistory(organizationId, to, reviewerId, notes, tx);
    await this.doctors.recomputeForOrganization(organizationId, tx);
    return { from: org.verificationStatus, to };
  }

  async detailForAdmin(organizationId: string) {
    const org = await this.repo.findById(organizationId);
    if (!org) throw notFound("Organization not found");
    return {
      ...org,
      clinics: await this.clinics.listForOrg(organizationId),
      members: await this.repo.members(organizationId),
      history: await this.repo.history(organizationId),
    };
  }

  // ───────────── Branches (clinics) ─────────────
  async listClinics(userId: string, organizationId: string) {
    await this.requireMember(userId, organizationId);
    return this.clinics.listForOrg(organizationId);
  }
  async createClinic(userId: string, organizationId: string, input: ClinicInput) {
    await this.requireMember(userId, organizationId, MANAGERS);
    const c = await this.clinics.createForOrg(organizationId, input);
    await this.audit.record({ actorId: userId, action: "clinic.created", entity: "Clinic", entityId: c.id, metadata: { organizationId } });
    return c;
  }
  async updateClinic(userId: string, organizationId: string, clinicId: string, patch: Partial<ClinicInput>) {
    await this.requireMember(userId, organizationId, MANAGERS);
    const c = await this.clinics.updateInOrg(organizationId, clinicId, patch);
    await this.audit.record({ actorId: userId, action: "clinic.updated", entity: "Clinic", entityId: clinicId });
    return c;
  }
  /**
   * Soft-deletes a branch, detaches its doctors and re-evaluates their bookability atomically.
   * NOTE (Phase 4): once appointments exist, deletion must be refused or future appointments cancelled first.
   */
  async removeClinic(userId: string, organizationId: string, clinicId: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    await this.prisma.$transaction(async (tx) => {
      await this.clinics.getInOrg(organizationId, clinicId, tx);
      const upcoming = await this.repo.upcomingAppointments({ clinicId }, tx);
      if (upcoming > 0) throw UPCOMING(upcoming);
      const ids = (await this.repo.doctorIdsOfClinic(clinicId, tx)).map((d) => d.doctorId);
      await tx.doctorClinic.updateMany({ where: { clinicId }, data: { active: false } });
      await this.clinics.removeInOrg(organizationId, clinicId, tx);
      for (const id of ids) await this.doctors.recomputeBookable(id, tx);
    });
    await this.audit.record({ actorId: userId, action: "clinic.removed", entity: "Clinic", entityId: clinicId });
  }

  // ───────────── Doctors ─────────────
  async listDoctors(userId: string, organizationId: string) {
    await this.requireMember(userId, organizationId); // receptionists may see who works here (names/status only)
    return this.repo.doctors(organizationId);
  }
  async detachDoctor(userId: string, organizationId: string, clinicId: string, doctorId: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    await this.clinics.getInOrg(organizationId, clinicId);
    const upcoming = await this.repo.upcomingAppointments({ clinicId, doctorId });
    if (upcoming > 0) throw UPCOMING(upcoming);
    await this.doctors.unlinkFromClinics(doctorId, [clinicId]);
    await this.audit.record({ actorId: userId, action: "org.doctor_detached", entity: "Clinic", entityId: clinicId, metadata: { doctorId } });
  }

  // ───────────── Members ─────────────
  async listMembers(userId: string, organizationId: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    return this.repo.members(organizationId);
  }

  async removeMember(actorId: string, organizationId: string, targetUserId: string) {
    const actor = await this.requireMember(actorId, organizationId, MANAGERS);
    const target = await this.repo.memberById(organizationId, targetUserId);
    if (!target) throw notFound("Member not found");
    if (target.role === "OWNER") throw forbidden("The owner cannot be removed");
    if (target.role === "ADMIN" && actor.role !== "OWNER") throw forbidden("Only the owner can remove an administrator");
    await this.prisma.$transaction(async (tx) => {
      await this.repo.removeMember(organizationId, targetUserId, tx);
      if (target.role === "DOCTOR") {
        const doc = await this.doctors.findByUserId(targetUserId, tx);
        if (doc) {
          const ids = (await this.repo.clinicIdsOfOrg(organizationId, tx)).map((c) => c.id);
          const upcoming = await this.repo.upcomingAppointments({ clinicIds: ids, doctorId: doc.id }, tx);
          if (upcoming > 0) throw UPCOMING(upcoming);
          await this.doctors.unlinkFromClinics(doc.id, ids, tx);
        }
      }
    });
    await this.audit.record({ actorId, action: "org.member_removed", entity: "Organization", entityId: organizationId, metadata: { targetUserId } });
  }

  // ───────────── Invitations ─────────────
  async invite(actorId: string, organizationId: string, input: { email: string; role: "RECEPTIONIST" | "DOCTOR" | "ADMIN"; clinicId?: string }) {
    const actor = await this.requireMember(actorId, organizationId, MANAGERS);
    if (input.role === "ADMIN" && actor.role !== "OWNER") throw forbidden("Only the owner can invite administrators");
    if (input.clinicId) await this.clinics.getInOrg(organizationId, input.clinicId);
    const token = randomBytes(32).toString("base64url");
    const invite = await this.prisma.$transaction(async (tx) => {
      await this.repo.revokePendingInvites(organizationId, input.email, tx); // one live invite per email
      return this.repo.createInvite({
        organizationId, clinicId: input.clinicId, email: input.email, role: input.role,
        tokenHash: sha256(token), invitedById: actorId, expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      }, tx);
    });
    // The token leaves the system only through the invite sender (email). It is never returned by the API.
    await this.invites.send({ email: input.email, token, organizationName: actor.organization.name, role: input.role });
    await this.audit.record({ actorId, action: "org.invited", entity: "OrganizationInvite", entityId: invite.id, metadata: { role: input.role } });
    return { id: invite.id, email: invite.email, role: invite.role, expiresAt: invite.expiresAt };
  }

  async listInvites(userId: string, organizationId: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    return this.repo.pendingInvites(organizationId);
  }

  async revokeInvite(userId: string, organizationId: string, inviteId: string) {
    await this.requireMember(userId, organizationId, MANAGERS);
    const inv = await this.repo.invite(organizationId, inviteId);
    if (!inv) throw notFound("Invitation not found");
    await this.repo.revokeInvite(inv.id);
    await this.audit.record({ actorId: userId, action: "org.invite_revoked", entity: "OrganizationInvite", entityId: inv.id });
  }

  private async loadValidInvite(token: string, db: Db) {
    const inv = await this.repo.inviteByHash(sha256(token), db);
    if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date() || inv.organization.deletedAt) throw INVALID_INVITE();
    return inv;
  }

  /** An existing, signed-in user accepts. Their account email must match the invited address. */
  async acceptInvite(userId: string, token: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const inv = await this.loadValidInvite(token, tx);
      const user = await tx.user.findFirst({ where: { id: userId, deletedAt: null } });
      if (!user?.email || user.email.toLowerCase() !== inv.email) throw INVALID_INVITE(); // do not reveal who was invited
      const fits =
        (inv.role === "RECEPTIONIST" && user.role === "RECEPTIONIST") ||
        (inv.role === "DOCTOR" && user.role === "DOCTOR") ||
        (inv.role === "ADMIN" && user.role === ADMIN_ROLE_FOR[inv.organization.type]);
      if (!fits) throw new AppError("ROLE_MISMATCH", 409, "Your account type cannot accept this invitation");
      if (await this.repo.memberById(inv.organizationId, userId, tx)) throw conflict("You are already a member", "ALREADY_MEMBER");
      if ((await this.repo.markAccepted(inv.id, tx)).count === 0) throw INVALID_INVITE(); // lost a race
      await this.repo.addMember(inv.organizationId, userId, inv.role, tx);
      if (inv.role === "DOCTOR") {
        const doctor = await this.doctors.findByUserId(userId, tx);
        if (!doctor) throw new AppError("PROFILE_REQUIRED", 409, "Create your doctor profile before accepting");
        const clinicIds = inv.clinicId ? [inv.clinicId] : (await this.repo.clinicIdsOfOrg(inv.organizationId, tx)).map((c) => c.id);
        await this.doctors.linkToClinics(doctor.id, clinicIds, tx);
      }
      return inv;
    });
    await this.audit.record({ actorId: userId, action: "org.invite_accepted", entity: "Organization", entityId: result.organizationId });
    return { organizationId: result.organizationId, role: result.role };
  }

  /** Receptionist onboarding: possession of the emailed token proves the address, so the account is created active. */
  async acceptInviteNewUser(input: { token: string; fullName: string; password: string }) {
    const passwordHash = await hashPassword(input.password);
    const out = await this.prisma.$transaction(async (tx) => {
      const inv = await this.loadValidInvite(input.token, tx);
      if (inv.role !== "RECEPTIONIST") throw INVALID_INVITE();
      if (await tx.user.findUnique({ where: { email: inv.email } })) throw INVALID_INVITE(); // existing users sign in and accept instead
      if ((await this.repo.markAccepted(inv.id, tx)).count === 0) throw INVALID_INVITE();
      const user = await tx.user.create({ data: { email: inv.email, fullName: input.fullName, role: "RECEPTIONIST", status: "ACTIVE", passwordHash } });
      await this.repo.addMember(inv.organizationId, user.id, "RECEPTIONIST", tx);
      return { userId: user.id, organizationId: inv.organizationId, email: inv.email };
    });
    await this.audit.record({ actorId: out.userId, action: "org.invite_accepted", entity: "Organization", entityId: out.organizationId, metadata: { newUser: true } });
    // The address is returned so the client can sign the new user in; whoever holds the emailed token already controls it.
    return { organizationId: out.organizationId, email: out.email };
  }
}

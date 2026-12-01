import type { PrismaClient, VerificationStatus } from "@prisma/client";
import { AppError, badRequest, conflict, notFound } from "../../platform/errors.js";
import type { Db } from "../../platform/db.js";
import { assertSubmittable, targetFor, type ReviewAction } from "../../platform/verification-state.js";
import { MAX_DOC_BYTES, credentialKey, isCredentialKeyOf, type StorageProvider } from "../../adapters/storage.js";
import { sniffDocumentType, type MalwareScanner } from "../../adapters/scanner.js";
import type { AuditService } from "../audit/audit.service.js";
import type { ClinicsService } from "../clinics/clinics.service.js";
import type { ClinicInput } from "../clinics/clinics.validators.js";
import type { DoctorsRepository } from "./doctors.repository.js";
import type { ProfileInput } from "./doctors.validators.js";

const SIGNED_URL_TTL_SEC = 300;

export class DoctorsService {
  constructor(
    private prisma: PrismaClient,
    private repo: DoctorsRepository,
    private clinics: ClinicsService,
    private storage: StorageProvider,
    private scanner: MalwareScanner,
    private audit: AuditService,
  ) {}

  listSpecializations() {
    return this.repo.listSpecializations();
  }

  // ───────────── Profile ─────────────
  private async resolveSpecializations(slugs: string[]) {
    const found = await this.repo.specializationsBySlug(slugs);
    const missing = slugs.filter((s) => !found.some((f) => f.slug === s));
    if (missing.length) throw badRequest("Unknown specialization", { missing });
    return found;
  }

  async createProfile(userId: string, input: ProfileInput) {
    if (await this.repo.findByUserId(userId)) throw conflict("A doctor profile already exists", "PROFILE_EXISTS");
    const specs = await this.resolveSpecializations(input.specializationSlugs);
    const { specializationSlugs: _s, ...data } = input;
    const doctor = await this.prisma.doctor.create({
      data: {
        ...data,
        userId,
        // Profiles are never bookable or verified at creation; only the admin review path changes that.
        verificationStatus: "DRAFT",
        publiclyBookable: false,
        specializations: { create: specs.map((s, i) => ({ specializationId: s.id, isPrimary: i === 0 })) },
      },
    });
    await this.audit.record({ actorId: userId, action: "doctor.profile_created", entity: "Doctor", entityId: doctor.id });
    return this.getMine(userId);
  }

  async getMine(userId: string) {
    const d = await this.repo.findByUserId(userId);
    if (!d) throw notFound("Create your doctor profile first");
    return this.repo.full(d.id);
  }

  /**
   * Fees, bio, languages and booking mode can change freely. Changing identity-bearing fields (display name,
   * specializations) on a VERIFIED profile invalidates what the reviewer approved, so it requires explicit
   * confirmation and sends the profile back to SUBMITTED: it leaves public search until re-approved.
   */
  async updateMine(userId: string, patch: Partial<ProfileInput> & { confirmReverification?: boolean }) {
    const d = await this.requireOwn(userId);
    const { specializationSlugs, confirmReverification, ...data } = patch;
    const offersOnline = data.offersOnline ?? d.offersOnline;
    const onlineFee = data.onlineFeePaise === undefined ? d.onlineFeePaise : data.onlineFeePaise;
    if (offersOnline && onlineFee == null) throw badRequest("onlineFeePaise is required when offersOnline is true");
    const specs = specializationSlugs ? await this.resolveSpecializations(specializationSlugs) : null;

    let specsChanged = false;
    if (specs) {
      const current = new Set((await this.prisma.doctorSpecialization.findMany({ where: { doctorId: d.id } })).map((c) => c.specializationId));
      specsChanged = specs.length !== current.size || specs.some((s) => !current.has(s.id));
    }
    const identityChanged = (data.displayName !== undefined && data.displayName !== d.displayName) || specsChanged;
    const reverify = identityChanged && d.verificationStatus === "VERIFIED";
    if (reverify && !confirmReverification) {
      throw new AppError("REVERIFICATION_REQUIRED", 409,
        "Changing your name or specializations requires re-verification and removes your public listing until it is approved. Resend with confirmReverification: true to proceed.");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.doctor.update({ where: { id: d.id }, data });
      if (reverify) await this.setStatus(d.id, "SUBMITTED", userId, "Re-verification: name or specializations changed", tx);
      if (specs) {
        await tx.doctorSpecialization.deleteMany({ where: { doctorId: d.id } });
        await tx.doctorSpecialization.createMany({ data: specs.map((s, i) => ({ doctorId: d.id, specializationId: s.id, isPrimary: i === 0 })) });
      }
    });
    await this.audit.record({ actorId: userId, action: reverify ? "doctor.reverification_triggered" : "doctor.profile_updated", entity: "Doctor", entityId: d.id });
    return this.repo.full(d.id);
  }

  private async requireOwn(userId: string) {
    const d = await this.repo.findByUserId(userId);
    if (!d) throw notFound("Create your doctor profile first");
    return d;
  }

  // ───────────── Credentials ─────────────
  async requestUploadUrl(userId: string, filename: string, contentType: string) {
    const d = await this.requireOwn(userId);
    const key = credentialKey(d.id, filename);
    const t = await this.storage.createUploadUrl(key, contentType, MAX_DOC_BYTES);
    return { key, uploadUrl: t.url, uploadMethod: t.method, uploadFields: t.fields, expiresInSec: t.expiresInSec, maxBytes: MAX_DOC_BYTES };
  }

  /**
   * Attaching a credential is gated: the uploaded object must exist, be a real PDF/JPEG/PNG (judged by its bytes, not
   * the client's claim), and pass a malware scan. Infected or disguised files are deleted and refused; if the scanner
   * itself is unavailable the credential is kept as ERROR (never assumed clean) and can be re-scanned.
   */
  async addCredential(userId: string, input: { type: string; registrationNo?: string; issuingBody?: string; documentKey: string }) {
    const d = await this.requireOwn(userId);
    // A key must live under this doctor's own prefix: you cannot attach someone else's document.
    if (!isCredentialKeyOf(d.id, input.documentKey)) throw badRequest("Invalid document key");
    const bytes = await this.readUpload(input.documentKey);
    const c = await this.prisma.doctorCredential.create({ data: { ...input, doctorId: d.id } });
    await this.audit.record({ actorId: userId, action: "doctor.credential_added", entity: "DoctorCredential", entityId: c.id });
    return this.toCredentialDto(await this.scanCredential(userId, c.id, c.documentKey, bytes));
  }

  async rescanCredential(userId: string, credentialId: string) {
    const d = await this.requireOwn(userId);
    const c = await this.repo.credentialById(d.id, credentialId);
    if (!c) throw notFound("Credential not found");
    if (c.scanStatus === "CLEAN") return this.toCredentialDto(c);
    const bytes = await this.storage.read(c.documentKey, MAX_DOC_BYTES).catch(() => null);
    if (!bytes) {
      await this.prisma.doctorCredential.delete({ where: { id: c.id } });
      throw new AppError("UPLOAD_NOT_FOUND", 422, "The uploaded file is no longer available. Please upload it again.");
    }
    return this.toCredentialDto(await this.scanCredential(userId, c.id, c.documentKey, bytes));
  }

  private async readUpload(key: string) {
    let bytes: Buffer | null;
    try { bytes = await this.storage.read(key, MAX_DOC_BYTES); }
    catch { throw new AppError("UPLOAD_REJECTED", 422, "The file is too large (limit 10 MB)."); }
    if (!bytes || bytes.length === 0) throw new AppError("UPLOAD_NOT_FOUND", 422, "Upload the file first, then attach it.");
    if (!sniffDocumentType(bytes)) {
      await this.storage.remove(key).catch(() => undefined);
      throw new AppError("UPLOAD_REJECTED", 422, "Only PDF, JPEG or PNG files are accepted.");
    }
    return bytes;
  }

  private async scanCredential(userId: string, id: string, key: string, bytes: Buffer) {
    let verdict;
    try {
      verdict = await this.scanner.scan(bytes);
    } catch {
      await this.audit.record({ actorId: userId, action: "doctor.credential_scan_error", entity: "DoctorCredential", entityId: id });
      return this.prisma.doctorCredential.update({ where: { id }, data: { scanStatus: "ERROR", scannedAt: new Date() } });
    }
    if (verdict.verdict === "INFECTED") {
      await this.storage.remove(key).catch(() => undefined);
      await this.prisma.doctorCredential.delete({ where: { id } });
      await this.audit.record({ actorId: userId, action: "doctor.credential_malware_blocked", entity: "DoctorCredential", entityId: id, metadata: { signature: verdict.signature } });
      throw new AppError("UPLOAD_REJECTED", 422, "This file was blocked by the security scan and has been deleted.");
    }
    return this.prisma.doctorCredential.update({ where: { id }, data: { scanStatus: "CLEAN", scannedAt: new Date() } });
  }

  async listCredentials(userId: string) {
    const d = await this.requireOwn(userId);
    return (await this.repo.credentials(d.id)).map((c) => this.toCredentialDto(c));
  }

  async deleteCredential(userId: string, credentialId: string) {
    const d = await this.requireOwn(userId);
    const c = await this.repo.credentialById(d.id, credentialId);
    if (!c) throw notFound("Credential not found");
    if (d.verificationStatus === "VERIFIED" && c.type === "MEDICAL_REGISTRATION") {
      throw new AppError("CREDENTIAL_LOCKED", 409, "A verified medical registration cannot be removed. Contact support to change it.");
    }
    await this.prisma.doctorCredential.delete({ where: { id: c.id } });
    await this.storage.remove(c.documentKey).catch(() => undefined);
    await this.audit.record({ actorId: userId, action: "doctor.credential_removed", entity: "DoctorCredential", entityId: c.id });
  }

  /** Owner-facing DTO never includes the storage key. */
  private toCredentialDto(c: { id: string; type: string; registrationNo: string | null; issuingBody: string | null; createdAt: Date; scanStatus: string }) {
    return { id: c.id, type: c.type, registrationNo: c.registrationNo, issuingBody: c.issuingBody, createdAt: c.createdAt, scanStatus: c.scanStatus };
  }

  /** Admin-only: credentials with short-lived signed download URLs. Callers must audit the access. */
  async credentialsForReview(doctorId: string) {
    const rows = await this.repo.credentials(doctorId);
    // Only documents that passed the malware scan are ever linked for download; the rest are listed without a link.
    return Promise.all(rows.map(async (c) => ({
      ...this.toCredentialDto(c),
      downloadUrl: c.scanStatus === "CLEAN" ? await this.storage.createDownloadUrl(c.documentKey, SIGNED_URL_TTL_SEC) : null,
      ...(c.scanStatus === "CLEAN" && { expiresInSec: SIGNED_URL_TTL_SEC }),
    })));
  }

  // ───────────── Practice (independent clinic) ─────────────
  async createPractice(userId: string, input: ClinicInput) {
    const d = await this.requireOwn(userId);
    const clinic = await this.prisma.$transaction(async (tx) => {
      const c = await this.clinics.createIndependent(input, tx);
      await tx.doctorClinic.create({ data: { doctorId: d.id, clinicId: c.id } });
      await this.recomputeBookable(d.id, tx);
      return c;
    });
    await this.audit.record({ actorId: userId, action: "doctor.practice_created", entity: "Clinic", entityId: clinic.id });
    return clinic;
  }

  async myClinics(userId: string) {
    const d = await this.requireOwn(userId);
    return (await this.repo.linksForBookability(d.id)).map((l) => l.clinic);
  }

  // ───────────── Verification ─────────────
  async submit(userId: string) {
    const d = await this.requireOwn(userId);
    assertSubmittable(d.verificationStatus);
    const full = (await this.repo.full(d.id))!;
    const creds = await this.repo.credentials(d.id);
    const missing: string[] = [];
    if (full.specializations.length === 0) missing.push("specialization");
    const registrations = creds.filter((c) => c.type === "MEDICAL_REGISTRATION");
    if (registrations.length === 0) missing.push("medical registration credential");
    else if (!registrations.some((c) => c.scanStatus === "CLEAN")) missing.push("a medical registration that has passed the security scan");
    if (full.clinics.length === 0) missing.push("clinic or practice location");
    if (missing.length) throw new AppError("PROFILE_INCOMPLETE", 422, "Complete your profile before submitting", { missing });
    await this.setStatus(d.id, "SUBMITTED", userId, "Submitted for verification");
    await this.audit.record({ actorId: userId, action: "doctor.submitted", entity: "Doctor", entityId: d.id });
    return this.repo.full(d.id);
  }

  /** Admin review step. Runs inside the caller's transaction so status and bookability change atomically. */
  async applyReview(doctorId: string, action: ReviewAction, reviewerId: string, notes: string | undefined, tx: Db) {
    await tx.$queryRaw`SELECT id FROM "Doctor" WHERE id = ${doctorId}::uuid FOR UPDATE`; // serialize concurrent reviewers
    const d = await this.repo.findById(doctorId, tx);
    if (!d) throw notFound("Doctor not found");
    const to = targetFor(action, d.verificationStatus);
    await this.setStatus(d.id, to, reviewerId, notes, tx);
    return { from: d.verificationStatus, to };
  }

  private async setStatus(doctorId: string, to: VerificationStatus, reviewerId: string, notes: string | undefined, db: Db = this.prisma) {
    await db.doctor.update({ where: { id: doctorId }, data: { verificationStatus: to } });
    await db.doctorVerification.create({ data: { doctorId, status: to, reviewerId, notes } });
    await this.recomputeBookable(doctorId, db);
  }

  /**
   * THE bookability rule. A doctor is publicly bookable only if: not deleted, admin-VERIFIED, and linked to at least one
   * active, non-deleted clinic that is either independent or belongs to a VERIFIED organization.
   * Called on every event that can change the answer (review, clinic link/unlink, org review, clinic removal).
   */
  async recomputeBookable(doctorId: string, db: Db = this.prisma) {
    const d = await db.doctor.findUnique({ where: { id: doctorId }, include: { user: { select: { status: true } } } });
    if (!d) return false;
    const links = await this.repo.linksForBookability(doctorId, db);
    const hasValidLocation = links.some(
      (l) => !l.clinic.deletedAt && (l.clinic.organizationId === null ||
        (l.clinic.organization?.verificationStatus === "VERIFIED" && !l.clinic.organization.deletedAt)),
    );
    const bookable = !d.deletedAt && d.user.status === "ACTIVE" && d.verificationStatus === "VERIFIED" && hasValidLocation;
    if (bookable !== d.publiclyBookable) await db.doctor.update({ where: { id: doctorId }, data: { publiclyBookable: bookable } });
    return bookable;
  }

  // ───────────── Clinic linking (used by organizations) ─────────────
  async linkToClinics(doctorId: string, clinicIds: string[], db: Db = this.prisma) {
    for (const clinicId of clinicIds) {
      await db.doctorClinic.upsert({
        where: { doctorId_clinicId: { doctorId, clinicId } },
        create: { doctorId, clinicId },
        update: { active: true },
      });
    }
    await this.recomputeBookable(doctorId, db);
  }

  async unlinkFromClinics(doctorId: string, clinicIds: string[], db: Db = this.prisma) {
    await db.doctorClinic.updateMany({ where: { doctorId, clinicId: { in: clinicIds } }, data: { active: false } });
    await this.recomputeBookable(doctorId, db);
  }

  async recomputeForOrganization(organizationId: string, db: Db = this.prisma) {
    for (const { doctorId } of await this.repo.doctorIdsForOrg(organizationId, db)) await this.recomputeBookable(doctorId, db);
  }

  /**
   * The ONE place that decides whether a doctor can be booked at a location right now (used by booking and slot
   * listing). Re-derives the facts instead of trusting the cached flag: admin-VERIFIED, active account, and an
   * active link to a non-deleted clinic that is independent or in a VERIFIED organization.
   */
  async bookableLocations(doctorId: string, db: Db = this.prisma) {
    const d = await db.doctor.findFirst({ where: { id: doctorId, deletedAt: null }, include: { user: { select: { status: true } } } });
    if (!d || d.verificationStatus !== "VERIFIED" || !d.publiclyBookable || d.user.status !== "ACTIVE") return null;
    const links = await this.repo.linksForBookability(doctorId, db);
    const clinics = links
      .filter((l) => !l.clinic.deletedAt && (l.clinic.organizationId === null || (l.clinic.organization?.verificationStatus === "VERIFIED" && !l.clinic.organization.deletedAt)))
      .map((l) => l.clinic);
    return clinics.length ? { doctor: d, clinics } : null;
  }

  async assertBookableAt(doctorId: string, clinicId: string, db: Db = this.prisma) {
    const r = await this.bookableLocations(doctorId, db);
    const clinic = r?.clinics.find((c) => c.id === clinicId);
    if (!r || !clinic) throw notFound("This doctor is not available for booking at that location");
    return { doctor: r.doctor, clinic };
  }

  findByUserId(userId: string, db?: Db) {
    return this.repo.findByUserId(userId, db);
  }
  fullById(id: string) {
    return this.repo.full(id);
  }
  historyFor(doctorId: string) {
    return this.repo.history(doctorId);
  }
}

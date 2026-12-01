import type { PrismaClient, Prescription } from "@prisma/client";
import { AppError, forbidden } from "../../platform/errors.js";
import { openField, sealField } from "../../platform/field-crypto.js";
import type { Config } from "../../platform/config.js";
import type { AppointmentsService } from "../appointments/appointments.service.js";
import type { AuditService } from "../audit/audit.service.js";
import type { OutboxService } from "../outbox/outbox.service.js";
import type { Medicine, PrescriptionInput } from "./prescriptions.validators.js";

const HOUR = 3_600_000;
/** After the visit the doctor has this long to write and issue the summary. */
export const WRITE_WINDOW_DAYS = 7;
/** Once issued, the doctor can correct it for this long; after that it is a fixed record. */
export const AMEND_WINDOW_HOURS = 24;

type Content = { diagnosis?: string; advice?: string; medicines: Medicine[]; followUpOn?: string };
const isEmpty = (c: Content) => !c.diagnosis && !c.advice && c.medicines.length === 0;

/**
 * Visit summaries and prescriptions. Only the treating doctor can write one, only for a visit that has started, and only
 * the patient who booked it can read it, once issued. Clinical text is stored encrypted; the doctor's private notes
 * never leave the doctor's own view. Front-desk staff, support agents and admins have no access.
 */
export class PrescriptionsService {
  constructor(
    private prisma: PrismaClient, private appts: AppointmentsService, private audit: AuditService, private outbox: OutboxService,
    private cfg: Pick<Config, "DATA_ENC_KEY" | "MFA_ENC_KEY">, private clock: () => Date = () => new Date(),
  ) {}

  private get key() { return this.cfg.DATA_ENC_KEY ?? this.cfg.MFA_ENC_KEY; }
  private seal(c: Content) { return sealField(JSON.stringify(c), this.key); }
  private open(p: Pick<Prescription, "content">): Content {
    const c = JSON.parse(openField(p.content, this.key)) as Partial<Content>;
    return { diagnosis: c.diagnosis, advice: c.advice, medicines: c.medicines ?? [], followUpOn: c.followUpOn };
  }

  private canWriteNow(a: { status: string; endsAt: Date }) {
    return (a.status === "IN_PROGRESS" || a.status === "COMPLETED") && this.clock().getTime() <= a.endsAt.getTime() + WRITE_WINDOW_DAYS * 24 * HOUR;
  }
  private canEdit(a: { status: string; endsAt: Date }, p: Prescription | null) {
    if (!this.canWriteNow(a)) return false;
    if (!p || p.status === "DRAFT") return true;
    return this.clock().getTime() <= p.issuedAt!.getTime() + AMEND_WINDOW_HOURS * HOUR;
  }

  private async view(a: Awaited<ReturnType<AppointmentsService["participantFor"]>>["a"], p: Prescription, forDoctor: boolean) {
    const doc = await this.prisma.doctor.findUniqueOrThrow({
      where: { id: a.doctorId },
      select: { displayName: true, specializations: { include: { specialization: { select: { nameEn: true } } }, orderBy: { isPrimary: "desc" } }, credentials: { where: { registrationNo: { not: null } }, select: { registrationNo: true, issuingBody: true }, take: 1 } },
    });
    const c = this.open(p);
    return {
      id: p.id, status: p.status, version: p.version, issuedAt: p.issuedAt?.toISOString() ?? null, amendedAt: p.amendedAt?.toISOString() ?? null,
      diagnosis: c.diagnosis ?? null, advice: c.advice ?? null, medicines: c.medicines, followUpOn: c.followUpOn ?? null,
      ...(forDoctor && { privateNotes: p.privateNotes ? openField(p.privateNotes, this.key) : null }),
      visit: {
        appointmentId: a.id, startsAt: a.startsAt.toISOString(), mode: a.mode, timezone: a.clinic.timezone,
        clinic: { name: a.clinic.name, addressLine: a.clinic.addressLine, locality: a.clinic.locality, city: a.clinic.city },
        patientName: a.dependent?.fullName ?? a.patient.user.fullName,
        doctor: { name: doc.displayName, specializations: doc.specializations.map((s) => s.specialization.nameEn), registrationNo: doc.credentials[0]?.registrationNo ?? null, issuingBody: doc.credentials[0]?.issuingBody ?? null },
      },
    };
  }

  /** The doctor sees the draft or issued summary; the patient sees it only once issued. Everyone else gets 404. */
  async get(userId: string, appointmentId: string) {
    const { a, v } = await this.appts.participantFor(userId, appointmentId);
    const p = await this.prisma.prescription.findUnique({ where: { appointmentId } });
    if (v === "PATIENT") return { prescription: p?.status === "ISSUED" ? await this.view(a, p, false) : null, canEdit: false };
    return { prescription: p ? await this.view(a, p, true) : null, canEdit: this.canEdit(a, p), canWrite: this.canWriteNow(a) };
  }

  private async forWriting(userId: string, appointmentId: string) {
    const { a, v } = await this.appts.participantFor(userId, appointmentId);
    if (v !== "DOCTOR") throw forbidden("Only the treating doctor can write a visit summary");
    if (!this.canWriteNow(a)) throw new AppError("NOT_WRITABLE", 409, `A visit summary can be written once the visit has started, and for ${WRITE_WINDOW_DAYS} days after it ends.`);
    return a;
  }

  /** Saves the summary. A draft stays private; an issued one can be corrected for a day, and the patient is told. */
  async save(userId: string, appointmentId: string, input: PrescriptionInput) {
    const a = await this.forWriting(userId, appointmentId);
    const content: Content = { diagnosis: input.diagnosis || undefined, advice: input.advice || undefined, medicines: input.medicines, followUpOn: input.followUpOn };
    const privateNotes = input.privateNotes ? sealField(input.privateNotes, this.key) : null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const p = await tx.prescription.findUnique({ where: { appointmentId } });
      if (!p) {
        const row = await tx.prescription.create({ data: { appointmentId, doctorId: a.doctorId, patientId: a.patient.id, content: this.seal(content), privateNotes } });
        await this.audit.record({ actorId: userId, action: "prescription.drafted", entity: "Prescription", entityId: row.id }, undefined, tx);
        return row;
      }
      if (p.status === "DRAFT") return tx.prescription.update({ where: { id: p.id }, data: { content: this.seal(content), privateNotes } });
      if (!this.canEdit(a, p)) throw new AppError("LOCKED", 409, `This summary was issued more than ${AMEND_WINDOW_HOURS} hours ago and can no longer be changed.`);
      if (isEmpty(content)) throw new AppError("EMPTY_PRESCRIPTION", 422, "An issued summary cannot be emptied.");
      const row = await tx.prescription.update({ where: { id: p.id }, data: { content: this.seal(content), privateNotes, version: { increment: 1 }, amendedAt: this.clock() } });
      await this.outbox.add(tx, "prescription.amended", appointmentId, { appointmentId, prescriptionId: row.id, version: row.version });
      await this.audit.record({ actorId: userId, action: "prescription.amended", entity: "Prescription", entityId: row.id, metadata: { version: row.version } }, undefined, tx);
      return row;
    });
    return { prescription: await this.view(a, saved, true), canEdit: this.canEdit(a, saved), canWrite: true };
  }

  /** Makes the summary visible to the patient and tells them. Idempotent. */
  async issue(userId: string, appointmentId: string) {
    const a = await this.forWriting(userId, appointmentId);
    const p = await this.prisma.prescription.findUnique({ where: { appointmentId } });
    if (!p) throw new AppError("NO_DRAFT", 409, "Save the visit summary before issuing it.");
    if (p.status === "ISSUED") return { prescription: await this.view(a, p, true), canEdit: this.canEdit(a, p), canWrite: true };
    if (isEmpty(this.open(p))) throw new AppError("EMPTY_PRESCRIPTION", 422, "Add a diagnosis, advice or at least one medicine before issuing.");
    const issued = await this.prisma.$transaction(async (tx) => {
      const now = this.clock();
      const res = await tx.prescription.updateMany({ where: { id: p.id, status: "DRAFT" }, data: { status: "ISSUED", issuedAt: now } });
      const row = await tx.prescription.findUniqueOrThrow({ where: { id: p.id } });
      if (res.count === 1) { // only the request that actually issued it notifies and audits
        await this.outbox.add(tx, "prescription.issued", appointmentId, { appointmentId, prescriptionId: p.id });
        await this.audit.record({ actorId: userId, action: "prescription.issued", entity: "Prescription", entityId: p.id }, undefined, tx);
      }
      return row;
    });
    return { prescription: await this.view(a, issued, true), canEdit: this.canEdit(a, issued), canWrite: true };
  }

  /** The patient's issued summaries, newest first. Only the account that booked the visit sees it (including visits booked for family). */
  async listForPatient(userId: string, q: { skip: number; take: number }) {
    const where = { status: "ISSUED" as const, patient: { userId } };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.prescription.findMany({
        where, orderBy: [{ issuedAt: "desc" }, { id: "asc" }], skip: q.skip, take: q.take,
        include: { doctor: { select: { displayName: true } }, appointment: { select: { startsAt: true, dependent: { select: { fullName: true } } } } },
      }),
      this.prisma.prescription.count({ where }),
    ]);
    return {
      total,
      rows: rows.map((p) => {
        const c = this.open(p);
        return {
          appointmentId: p.appointmentId, issuedAt: p.issuedAt!.toISOString(), version: p.version, doctorName: p.doctor.displayName, visitDate: p.appointment.startsAt.toISOString(),
          forName: p.appointment.dependent?.fullName ?? null, diagnosis: c.diagnosis ?? null, medicineCount: c.medicines.length,
        };
      }),
    };
  }
}

import type { AppointmentStatus, Prisma, PrismaClient, Role } from "@prisma/client";
import { createHash } from "node:crypto";
import { AppError, badRequest, forbidden, notFound } from "../../platform/errors.js";
import type { Db } from "../../platform/db.js";
import { hours, minutes } from "../../platform/time.js";
import { openField, sealField } from "../../platform/field-crypto.js";
import type { AuditService } from "../audit/audit.service.js";
import type { AvailabilityService } from "../availability/availability.service.js";
import { matchRule } from "../availability/slots.js";
import type { DoctorsService } from "../doctors/doctors.service.js";
import type { OrganizationsService } from "../organizations/organizations.service.js";
import type { OutboxService } from "../outbox/outbox.service.js";
import { toDto, type Viewer } from "./appointments.dto.js";
import type { Appt, AppointmentsRepository } from "./appointments.repository.js";

/** The shape of an appointment as other modules receive it from this service (they may not import the repository). */
export type { Appt };
import type { BookInput, ListQuery } from "./appointments.validators.js";
import { ACTIVE_STATUSES, CANCELLABLE, RESCHEDULABLE, assertTransition } from "./state-machine.js";

export type EngineConfig = {
  HOLD_MINUTES: number; APPROVAL_WINDOW_HOURS: number; CANCEL_FREE_HOURS: number; MIN_LEAD_MINUTES: number;
  BOOKING_HORIZON_DAYS: number; MAX_RESCHEDULES: number; MAX_PENDING_PAYMENT_HOLDS: number; MAX_PENDING_APPROVALS: number; ONLINE_CONSULTS_ENABLED: boolean;
  /** Encrypts the visit reason at rest. Falls back to MFA_ENC_KEY when no dedicated data key is set. */
  MFA_ENC_KEY: string; DATA_ENC_KEY?: string;
};

const TX = { maxWait: 15_000, timeout: 30_000 };
const CHECKIN_EARLY_MIN = 120;
const CHECKIN_LATE_MIN = 30;

type Ctx = { actorId: string | null; reason?: string; cancelledBy?: string; cancelledLate?: boolean; holdExpiresAt?: Date | null };
export type PaymentOutcome =
  | { outcome: "CONFIRMED" | "PENDING_APPROVAL" | "ALREADY_APPLIED" }
  | { outcome: "REVIVED_CONFIRMED" | "REVIVED_PENDING_APPROVAL" }
  | { outcome: "SLOT_LOST" | "NOT_PAYABLE"; refundRequired: true };

/** Deterministic hash of a request body, so a reused idempotency key with different content is detected. */
const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) && !(x instanceof Date) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const hashOf = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");

/** Database-level conflicts become user-facing outcomes. The constraints are the real guard; this is just translation. */
function mapDbConflict(e: unknown): AppError | null {
  const text = `${(e as Error)?.message ?? ""} ${JSON.stringify((e as { meta?: unknown })?.meta ?? "")}`;
  if (text.includes("slot_no_overlap")) return new AppError("SLOT_UNAVAILABLE", 409, "That time was just taken. Please choose another slot.");
  if (text.includes("appt_person_no_overlap")) return new AppError("ALREADY_BOOKED_AT_THAT_TIME", 409, "You already have an appointment at that time.");
  return null;
}
const isIdempotencyClash = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" && JSON.stringify((e as { meta?: unknown }).meta ?? "").includes("key");

export class AppointmentsService {
  constructor(
    private prisma: PrismaClient,
    private repo: AppointmentsRepository,
    private doctors: DoctorsService,
    private availability: AvailabilityService,
    private orgs: OrganizationsService,
    private outbox: OutboxService,
    private audit: AuditService,
    private cfg: EngineConfig,
    /** Injectable so time-dependent rules (lead time, hold expiry, cancellation window) are testable deterministically. */
    private clock: () => Date = () => new Date(),
  ) {}

  private get dataKey() { return this.cfg.DATA_ENC_KEY ?? this.cfg.MFA_ENC_KEY; }
  private dto(a: Appt, v: Viewer) {
    return toDto({ ...a, reason: a.reason ? openField(a.reason, this.dataKey) : a.reason }, v, this.cfg);
  }
  /** The visit reason is sensitive: it is stored encrypted and never kept in plaintext, including in saved idempotent replies. */
  private storable(dto: ReturnType<AppointmentsService["dto"]>) {
    const { reason: _omit, ...rest } = dto as { reason?: string } & Record<string, unknown>;
    return JSON.parse(JSON.stringify(rest));
  }

  // ───────────── Concurrency primitives ─────────────
  /** Serializes everything that allocates or frees one doctor's time. The DB exclusion constraint remains the backstop. */
  private async lockDoctor(tx: Db, doctorId: string) {
    await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${doctorId}::text, 0))) AS l`;
  }
  private async lockPatient(tx: Db, patientId: string) {
    await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${"patient:" + patientId}::text, 1))) AS l`;
  }

  /**
   * THE only writer of Appointment.status. Validates the move against the state table, applies it with a
   * compare-and-set (so two racing actors cannot both win), keeps the slot reservation in step, and records the
   * outbox event and audit entry in the same transaction.
   */
  private async transition(tx: Db, appt: Appt, to: AppointmentStatus, ctx: Ctx) {
    assertTransition(appt.status, to);
    const data: Prisma.AppointmentUpdateManyMutationInput = { status: to };
    if (to === "CANCELLED") Object.assign(data, { cancelledReason: ctx.reason ?? null, cancelledBy: ctx.cancelledBy ?? "SYSTEM", cancelledLate: !!ctx.cancelledLate });
    if (to === "REJECTED") Object.assign(data, { cancelledReason: ctx.reason ?? null, cancelledBy: "DOCTOR" });
    const res = await tx.appointment.updateMany({ where: { id: appt.id, status: appt.status }, data });
    if (res.count === 0) throw new AppError("STATE_CHANGED", 409, "This appointment was just changed by someone else. Refresh and try again.");

    const now = this.clock();
    if (to === "CONFIRMED") await tx.slotReservation.update({ where: { id: appt.reservationId }, data: { status: "CONFIRMED", holdExpiresAt: null } });
    else if (to === "PENDING_APPROVAL") {
      const until = ctx.holdExpiresAt ?? new Date(now.getTime() + hours(this.cfg.APPROVAL_WINDOW_HOURS));
      await tx.slotReservation.update({ where: { id: appt.reservationId }, data: { status: "HELD", holdExpiresAt: until } });
    } else if (to === "CANCELLED" || to === "REJECTED") await tx.slotReservation.update({ where: { id: appt.reservationId }, data: { status: "RELEASED", holdExpiresAt: null } });
    else if (to === "EXPIRED") await tx.slotReservation.update({ where: { id: appt.reservationId }, data: { status: "EXPIRED" } });

    const refundEligible = to === "CANCELLED" ? !ctx.cancelledLate : to === "REJECTED" || to === "EXPIRED" ? true : undefined;
    await this.outbox.add(tx, `appointment.${to.toLowerCase()}`, appt.id, {
      appointmentId: appt.id, status: to, from: appt.status, doctorId: appt.doctorId, clinicId: appt.clinicId, patientId: appt.patientId,
      patientUserId: appt.patient.userId, doctorUserId: appt.doctor.userId, startsAt: appt.startsAt.toISOString(), endsAt: appt.endsAt.toISOString(),
      ...(to === "CANCELLED" && { cancelledBy: ctx.cancelledBy ?? "SYSTEM", cancelledLate: !!ctx.cancelledLate }),
      ...(refundEligible !== undefined && { refundEligible }),
    });
    await this.audit.record({ actorId: ctx.actorId, action: `appointment.${to.toLowerCase()}`, entity: "Appointment", entityId: appt.id, metadata: { from: appt.status } }, undefined, tx);
  }

  /** Lazily frees this doctor's expired holds, inside the booking transaction, so an abandoned hold never blocks a slot. */
  private async releaseExpired(tx: Db, doctorId: string, now: Date) {
    for (const r of await this.repo.dueHoldsForDoctor(doctorId, now, tx)) {
      const appt = r.appointment ? await this.repo.full(r.appointment.id, tx) : null;
      if (appt && (appt.status === "PENDING_PAYMENT" || appt.status === "PENDING_APPROVAL")) await this.transition(tx, appt, "EXPIRED", { actorId: null });
      else await tx.slotReservation.update({ where: { id: r.id }, data: { status: "EXPIRED" } }); // orphaned hold
    }
  }

  // ───────────── Slot validation (never trusts the client) ─────────────
  private async validateSlot(tx: Db, doctorId: string, clinic: { id: string; timezone: string }, mode: "IN_PERSON" | "ONLINE", startsAt: Date, now: Date) {
    const notOffered = () => new AppError("SLOT_NOT_OFFERED", 409, "That time is not available for booking.");
    if (startsAt.getTime() < now.getTime() + minutes(this.cfg.MIN_LEAD_MINUTES)) throw notOffered();
    if (startsAt.getTime() > now.getTime() + hours(24 * this.cfg.BOOKING_HORIZON_DAYS)) throw notOffered();
    const { rules, exceptions } = await this.availability.scheduleFor(doctorId, clinic.id, startsAt, new Date(startsAt.getTime() + minutes(121)), tx);
    const rule = matchRule(rules, startsAt, clinic.timezone, mode);
    if (!rule) throw notOffered();
    const endsAt = new Date(startsAt.getTime() + minutes(rule.slotMinutes));
    if (exceptions.some((x) => x.startsAt < endsAt && startsAt < x.endsAt)) throw notOffered();
    return { endsAt, rule };
  }

  // ───────────── Booking ─────────────
  /**
   * Books a slot. One transaction: claim the idempotency key → lock the doctor → free expired holds → re-verify the
   * doctor, location, mode, payment mode and slot against the schedule → reserve (DB exclusion constraint) →
   * create the appointment in its first legal state → outbox. Replays of the same key return the original result.
   */
  async book(userId: string, input: BookInput, idemKey: string): Promise<{ appointment: ReturnType<AppointmentsService["dto"]>; replayed: boolean }> {
    const requestHash = hashOf(input);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.idempotencyKey.create({ data: { userId, key: idemKey, requestHash } });
        const patient = await this.repo.patientByUser(userId, tx);
        if (!patient) throw forbidden("Only patients can book appointments");
        if (input.dependentId && !(await this.repo.dependentOf(patient.id, input.dependentId, tx))) throw notFound("Family member not found");

        await this.lockPatient(tx, patient.id);
        await this.lockDoctor(tx, input.doctorId);
        const now = this.clock();
        await this.releaseExpired(tx, input.doctorId, now);

        const { doctor, clinic } = await this.doctors.assertBookableAt(input.doctorId, input.clinicId, tx);
        if (input.mode === "ONLINE" && !this.cfg.ONLINE_CONSULTS_ENABLED) throw new AppError("MODE_NOT_OFFERED", 409, "Online consultations are not available yet.");
        if (input.mode === "ONLINE" && !doctor.offersOnline) throw new AppError("MODE_NOT_OFFERED", 409, "This doctor does not offer online consultations.");
        if (input.mode === "ONLINE" && input.paymentMode !== "ONLINE") throw badRequest("Online consultations must be paid online.");
        if (input.paymentMode === "PAY_AT_CLINIC" && !doctor.payAtClinicEnabled) throw new AppError("PAY_AT_CLINIC_UNAVAILABLE", 409, "This doctor does not accept pay-at-clinic bookings.");

        // The fee is decided here, never taken from the client.
        const feePaise = input.mode === "ONLINE" ? (doctor.onlineFeePaise ?? doctor.consultationFeePaise) : doctor.consultationFeePaise;
        const { endsAt } = await this.validateSlot(tx, doctor.id, clinic, input.mode, input.startsAt, now);

        const needsPayment = input.paymentMode === "ONLINE" && feePaise > 0;
        const status: AppointmentStatus = needsPayment ? "PENDING_PAYMENT" : doctor.bookingMode === "INSTANT" ? "CONFIRMED" : "PENDING_APPROVAL";
        if (status === "PENDING_PAYMENT" && (await this.repo.countPatientHolds(patient.id, "PENDING_PAYMENT", tx)) >= this.cfg.MAX_PENDING_PAYMENT_HOLDS) {
          throw new AppError("TOO_MANY_HOLDS", 429, "Please complete or cancel your pending payments before booking more slots.");
        }
        if (status === "PENDING_APPROVAL" && (await this.repo.countPatientHolds(patient.id, "PENDING_APPROVAL", tx)) >= this.cfg.MAX_PENDING_APPROVALS) {
          throw new AppError("TOO_MANY_REQUESTS", 429, "You have too many requests awaiting a doctor's reply.");
        }

        const holdExpiresAt = status === "PENDING_PAYMENT" ? new Date(now.getTime() + minutes(this.cfg.HOLD_MINUTES))
          : status === "PENDING_APPROVAL" ? new Date(now.getTime() + hours(this.cfg.APPROVAL_WINDOW_HOURS)) : null;
        const reservation = await tx.slotReservation.create({
          data: { doctorId: doctor.id, startsAt: input.startsAt, endsAt, status: status === "CONFIRMED" ? "CONFIRMED" : "HELD", holdExpiresAt },
        });
        const created = await tx.appointment.create({
          data: {
            patientId: patient.id, dependentId: input.dependentId, doctorId: doctor.id, clinicId: clinic.id, reservationId: reservation.id,
            mode: input.mode, paymentMode: input.paymentMode, status, startsAt: input.startsAt, endsAt, feePaise, reason: input.reason ? sealField(input.reason, this.dataKey) : input.reason,
          },
        });
        const full = (await this.repo.full(created.id, tx))!;
        const base = { appointmentId: full.id, doctorId: full.doctorId, clinicId: full.clinicId, patientId: full.patientId, patientUserId: full.patient.userId, doctorUserId: full.doctor.userId, startsAt: full.startsAt.toISOString(), endsAt: full.endsAt.toISOString() };
        await this.outbox.add(tx, "appointment.created", full.id, { ...base, status });
        if (status !== "PENDING_PAYMENT") await this.outbox.add(tx, `appointment.${status.toLowerCase()}`, full.id, { ...base, status, from: null });
        await this.audit.record({ actorId: userId, action: "appointment.created", entity: "Appointment", entityId: full.id, metadata: { status } }, undefined, tx);

        const body = this.storable(this.dto(full, "PATIENT"));
        await tx.idempotencyKey.update({ where: { userId_key: { userId, key: idemKey } }, data: { response: body, statusCode: 201 } });
        return { appointment: JSON.parse(JSON.stringify(this.dto(full, "PATIENT"))), replayed: false };
      }, TX);
    } catch (e) {
      if (isIdempotencyClash(e)) return this.replay(userId, idemKey, requestHash);
      throw mapDbConflict(e) ?? e;
    }
  }

  private async replay(userId: string, key: string, requestHash: string) {
    const row = await this.prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
    if (!row) throw new AppError("REQUEST_IN_PROGRESS", 409, "Your previous request is still being processed. Please retry shortly.");
    if (row.requestHash !== requestHash) throw new AppError("IDEMPOTENCY_KEY_REUSED", 422, "This Idempotency-Key was already used for a different request.");
    if (!row.response) throw new AppError("REQUEST_IN_PROGRESS", 409, "Your previous request is still being processed. Please retry shortly.");
    // The saved reply never holds the visit reason (it is sensitive); put it back for people who may see it.
    const stored = row.response as { id?: string };
    const appt = stored.id ? await this.repo.full(stored.id) : null;
    const viewer = appt ? await this.viewerFor(userId, appt) : null;
    if (appt?.reason && viewer && viewer !== "STAFF") return { appointment: { ...stored, reason: openField(appt.reason, this.dataKey) } as never, replayed: true };
    return { appointment: stored as never, replayed: true };
  }

  // ───────────── Access ─────────────
  private async viewerFor(userId: string, a: Appt, db: Db = this.prisma): Promise<Viewer | null> {
    if (a.patient.userId === userId) return "PATIENT";
    if (a.doctor.userId === userId) return "DOCTOR";
    if (a.clinic.organizationId) {
      const role = await this.orgs.staffRole(userId, a.clinic.organizationId, db);
      if (role === "OWNER" || role === "ADMIN" || role === "RECEPTIONIST") return "STAFF";
    }
    return null;
  }

  /** Non-participants get 404, never 403: appointment ids must not be probeable. */
  private async access(userId: string, id: string, allowed: Viewer[]) {
    const a = await this.repo.full(id);
    const v = a ? await this.viewerFor(userId, a) : null;
    if (!a || !v) throw notFound("Appointment not found");
    if (!allowed.includes(v)) throw forbidden("You cannot perform this action on this appointment");
    return { a, v };
  }

  /** The appointment and the caller's role, for the two people on the visit only (front-desk staff are not on the call). */
  participantFor(userId: string, id: string) {
    return this.access(userId, id, ["PATIENT", "DOCTOR"]);
  }

  async get(userId: string, id: string) {
    const { a, v } = await this.access(userId, id, ["PATIENT", "DOCTOR", "STAFF"]);
    return this.dto(a, v);
  }

  async list(user: { id: string; role: Role }, q: ListQuery) {
    const where: Prisma.AppointmentWhereInput = {
      ...(q.status && { status: { in: q.status as AppointmentStatus[] } }),
      ...((q.from || q.to) && { startsAt: { ...(q.from && { gte: q.from }), ...(q.to && { lte: q.to }) } }),
    };
    let viewer: Viewer;
    if (user.role === "PATIENT") {
      viewer = "PATIENT";
      where.patient = { userId: user.id };
      if (q.doctorId) where.doctorId = q.doctorId;
    } else if (user.role === "DOCTOR") {
      viewer = "DOCTOR";
      where.doctor = { userId: user.id };
    } else if (user.role === "RECEPTIONIST" || user.role === "CLINIC_ADMIN" || user.role === "HOSPITAL_ADMIN") {
      viewer = "STAFF";
      if (!q.organizationId) throw badRequest("organizationId is required");
      const role = await this.orgs.staffRole(user.id, q.organizationId);
      if (!role || role === "DOCTOR") throw notFound("Organization not found");
      where.clinic = { organizationId: q.organizationId };
      if (q.clinicId) where.clinicId = q.clinicId;
      if (q.doctorId) where.doctorId = q.doctorId;
    } else {
      throw forbidden();
    }
    const { rows, total } = await this.repo.list(where, (q.page - 1) * q.pageSize, q.pageSize);
    return { rows: rows.map((r) => this.dto(r, viewer)), total };
  }

  // ───────────── Actions that move an appointment through its lifecycle ─────────────
  private async act(
    userId: string, id: string, allowed: Viewer[], to: AppointmentStatus,
    opts: { guard?: (a: Appt, v: Viewer, now: Date) => void; reason?: string } = {},
  ) {
    const { a, v } = await this.access(userId, id, allowed);
    const now = this.clock();
    opts.guard?.(a, v, now);
    const expired = await this.prisma.$transaction(async (tx) => {
      const cur = (await this.repo.full(id, tx))!;
      // An approval that arrives after its window is an expiry, not an approval.
      if (cur.status === "PENDING_APPROVAL" && cur.reservation.holdExpiresAt && cur.reservation.holdExpiresAt <= now && to !== "CANCELLED") {
        await this.transition(tx, cur, "EXPIRED", { actorId: null });
        return true;
      }
      await this.transition(tx, cur, to, { actorId: userId, reason: opts.reason });
      return false;
    }, TX);
    if (expired) throw new AppError("APPROVAL_WINDOW_EXPIRED", 409, "The window to answer this request has passed; it has expired.");
    return this.dto((await this.repo.full(id))!, v);
  }

  approve(userId: string, id: string) {
    return this.act(userId, id, ["DOCTOR", "STAFF"], "CONFIRMED", { guard: (a, _v, now) => { if (a.startsAt <= now) throw new AppError("TOO_LATE", 409, "This appointment time has already passed."); } });
  }
  reject(userId: string, id: string, reason: string) {
    return this.act(userId, id, ["DOCTOR", "STAFF"], "REJECTED", { reason });
  }
  checkIn(userId: string, id: string) {
    return this.act(userId, id, ["DOCTOR", "STAFF"], "CHECKED_IN", {
      guard: (a, _v, now) => {
        if (now.getTime() < a.startsAt.getTime() - minutes(CHECKIN_EARLY_MIN) || now.getTime() > a.endsAt.getTime() + minutes(CHECKIN_LATE_MIN)) {
          throw new AppError("OUTSIDE_CHECKIN_WINDOW", 409, "Check-in is only possible shortly before and during the appointment.");
        }
      },
    });
  }
  start(userId: string, id: string) {
    return this.act(userId, id, ["DOCTOR"], "IN_PROGRESS");
  }
  complete(userId: string, id: string) {
    return this.act(userId, id, ["DOCTOR"], "COMPLETED");
  }
  noShow(userId: string, id: string) {
    return this.act(userId, id, ["DOCTOR", "STAFF"], "NO_SHOW", { guard: (a, _v, now) => { if (now < a.startsAt) throw new AppError("TOO_EARLY", 409, "An appointment cannot be a no-show before it starts."); } });
  }

  /** Idempotent: cancelling an already-cancelled appointment returns it unchanged. */
  async cancel(userId: string, id: string, reason?: string) {
    const { a, v } = await this.access(userId, id, ["PATIENT", "DOCTOR", "STAFF"]);
    if (a.status === "CANCELLED") return this.dto(a, v);
    assertTransition(a.status, "CANCELLED");
    if (!CANCELLABLE.includes(a.status)) throw new AppError("INVALID_TRANSITION", 409, `An appointment that is ${a.status} cannot be cancelled`);
    const now = this.clock();
    if (a.startsAt <= now) throw new AppError("TOO_LATE", 409, "This appointment has already started.");
    // Only a patient cancelling a CONFIRMED visit inside the free window is "late". Withdrawing a request the doctor has
    // not accepted yet, abandoning an unpaid hold, and any provider-side cancellation are never late.
    const late = v === "PATIENT" && a.status === "CONFIRMED" && a.feePaise > 0 && a.startsAt.getTime() - now.getTime() < hours(this.cfg.CANCEL_FREE_HOURS);
    await this.prisma.$transaction(async (tx) => {
      const cur = (await this.repo.full(id, tx))!;
      if (cur.status === "CANCELLED") return;
      await this.transition(tx, cur, "CANCELLED", { actorId: userId, reason, cancelledBy: v === "PATIENT" ? "PATIENT" : v === "DOCTOR" ? "DOCTOR" : "STAFF", cancelledLate: late });
    }, TX);
    return this.dto((await this.repo.full(id))!, v);
  }

  // ───────────── Reschedule ─────────────
  /**
   * Moves an appointment to another slot of the same doctor, keeping its identity (and therefore its payment).
   * Atomic: the old slot is released and the new one reserved in one transaction, so a failure leaves the original
   * booking untouched. A patient moving an appointment of a request-mode doctor goes back to PENDING_APPROVAL.
   */
  async reschedule(userId: string, id: string, input: { startsAt: Date; clinicId?: string }, idemKey: string) {
    const requestHash = hashOf({ id, ...input });
    const { a, v } = await this.access(userId, id, ["PATIENT", "DOCTOR", "STAFF"]);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.idempotencyKey.create({ data: { userId, key: idemKey, requestHash } });
        await this.lockDoctor(tx, a.doctorId);
        const now = this.clock();
        await this.releaseExpired(tx, a.doctorId, now);

        const cur = (await this.repo.full(id, tx))!;
        if (!RESCHEDULABLE.includes(cur.status)) throw new AppError("INVALID_TRANSITION", 409, `An appointment that is ${cur.status} cannot be rescheduled`);
        if (cur.startsAt <= now) throw new AppError("TOO_LATE", 409, "This appointment has already started.");
        if (v === "PATIENT") {
          if (cur.rescheduleCount >= this.cfg.MAX_RESCHEDULES) throw new AppError("RESCHEDULE_LIMIT", 409, "This appointment has already been rescheduled the maximum number of times.");
          if (cur.startsAt.getTime() - now.getTime() < hours(this.cfg.CANCEL_FREE_HOURS)) throw new AppError("TOO_LATE_TO_RESCHEDULE", 409, "It is too close to the appointment to reschedule. Please cancel or contact the clinic.");
        }
        await this.applyMove(tx, cur, input, v, userId, now, "BY_PARTY");
        const fresh = this.dto((await this.repo.full(id, tx))!, v);
        await tx.idempotencyKey.update({ where: { userId_key: { userId, key: idemKey } }, data: { response: this.storable(fresh), statusCode: 200 } });
        return { appointment: JSON.parse(JSON.stringify(fresh)), replayed: false };
      }, TX);
    } catch (e) {
      if (isIdempotencyClash(e)) return this.replay(userId, idemKey, requestHash);
      throw mapDbConflict(e) ?? e;
    }
  }


  /**
   * Moves an appointment to another slot inside the caller's transaction (doctor already locked). The move is atomic: the old slot is
   * released and the new one reserved together, so any failure leaves the original booking untouched.
   * kind AGREED = the patient accepted a provider's proposal: it does not use up the patient's own reschedule allowance,
   * never goes back to waiting for approval, and the provider (not the patient) is told.
   */
  private async applyMove(tx: Db, cur: Appt, input: { startsAt: Date; clinicId?: string }, v: Viewer, userId: string, now: Date, kind: "BY_PARTY" | "AGREED") {
    const id = cur.id;
    const { doctor, clinic } = await this.doctors.assertBookableAt(cur.doctorId, input.clinicId ?? cur.clinicId, tx);
    const { endsAt } = await this.validateSlot(tx, doctor.id, clinic, cur.mode, input.startsAt, now);
    if (input.startsAt.getTime() === cur.startsAt.getTime() && clinic.id === cur.clinicId) throw badRequest("Choose a different time.");

    // Release first so an adjacent or overlapping new slot is not blocked by the appointment's own old slot.
    await tx.slotReservation.update({ where: { id: cur.reservationId }, data: { status: "RELEASED", holdExpiresAt: null } });
    const patientMove = kind === "BY_PARTY" && v === "PATIENT";
    const toRequest = patientMove && cur.status === "CONFIRMED" && doctor.bookingMode === "REQUEST";
    const keepsHold = cur.status === "PENDING_APPROVAL";
    const reservation = await tx.slotReservation.create({
      data: {
        doctorId: doctor.id, startsAt: input.startsAt, endsAt,
        status: cur.status === "CONFIRMED" && !toRequest ? "CONFIRMED" : "HELD",
        holdExpiresAt: keepsHold ? cur.reservation.holdExpiresAt : toRequest ? new Date(now.getTime() + hours(this.cfg.APPROVAL_WINDOW_HOURS)) : null,
      },
    });
    const moved = await tx.appointment.updateMany({
      where: { id, status: cur.status },
      data: { startsAt: input.startsAt, endsAt, clinicId: clinic.id, reservationId: reservation.id, ...(patientMove && { rescheduleCount: { increment: 1 } }) },
    });
    if (moved.count === 0) throw new AppError("STATE_CHANGED", 409, "This appointment was just changed by someone else. Refresh and try again.");
    if (toRequest) await this.transition(tx, (await this.repo.full(id, tx))!, "PENDING_APPROVAL", { actorId: userId, holdExpiresAt: reservation.holdExpiresAt });

    await this.outbox.add(tx, "appointment.rescheduled", id, {
      appointmentId: id, doctorId: doctor.id, clinicId: clinic.id, patientId: cur.patientId, patientUserId: cur.patient.userId, doctorUserId: cur.doctor.userId,
      fromStartsAt: cur.startsAt.toISOString(), startsAt: input.startsAt.toISOString(), endsAt: endsAt.toISOString(), by: kind === "AGREED" ? "PATIENT" : v, status: toRequest ? "PENDING_APPROVAL" : cur.status,
    });
    await this.audit.record({ actorId: userId, action: "appointment.rescheduled", entity: "Appointment", entityId: id, metadata: { by: v, ...(kind === "AGREED" && { viaProposal: true }) } }, undefined, tx);
  }

  // ───────────── Provider-proposed reschedule ─────────────
  /**
   * A doctor or front desk asks the patient to move a CONFIRMED appointment to another time at the same place. The patient's
   * slot stays booked until they answer. The proposed time is NOT held (another patient may take it first; accepting then fails
   * politely). One open proposal per appointment (a database rule), and it lapses on its own if unanswered.
   */
  async proposeReschedule(userId: string, id: string, input: { startsAt: Date; note?: string }) {
    const { a, v } = await this.access(userId, id, ["DOCTOR", "STAFF"]);
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockDoctor(tx, a.doctorId);
        const now = this.clock();
        await this.releaseExpired(tx, a.doctorId, now);
        const cur = (await this.repo.full(id, tx))!;
        if (cur.status !== "CONFIRMED") throw new AppError("INVALID_TRANSITION", 409, "Only a confirmed appointment can be moved.");
        if (cur.startsAt.getTime() - now.getTime() <= hours(1)) throw new AppError("TOO_LATE_TO_PROPOSE", 409, "It is too close to the appointment to propose a new time. Please cancel it instead.");
        if (cur.rescheduleProposals.length) throw new AppError("PROPOSAL_PENDING", 409, "A new time has already been proposed and is waiting for the patient's answer.");
        const { doctor, clinic } = await this.doctors.assertBookableAt(cur.doctorId, cur.clinicId, tx);
        const { endsAt } = await this.validateSlot(tx, doctor.id, clinic, cur.mode, input.startsAt, now);
        if (input.startsAt.getTime() === cur.startsAt.getTime()) throw badRequest("Choose a different time.");
        const expiresAt = new Date(Math.min(now.getTime() + hours(this.cfg.APPROVAL_WINDOW_HOURS), cur.startsAt.getTime() - minutes(30)));
        const p = await tx.rescheduleProposal.create({ data: { appointmentId: id, proposedByUserId: userId, clinicId: cur.clinicId, startsAt: input.startsAt, endsAt, note: input.note || null, expiresAt } });
        await this.outbox.add(tx, "appointment.reschedule_proposed", id, {
          appointmentId: id, proposalId: p.id, doctorId: cur.doctorId, clinicId: cur.clinicId, patientId: cur.patientId, patientUserId: cur.patient.userId, doctorUserId: cur.doctor.userId,
          fromStartsAt: cur.startsAt.toISOString(), startsAt: input.startsAt.toISOString(), endsAt: endsAt.toISOString(),
        });
        await this.audit.record({ actorId: userId, action: "appointment.reschedule_proposed", entity: "Appointment", entityId: id, metadata: { proposalId: p.id } }, undefined, tx);
      }, TX);
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002") throw new AppError("PROPOSAL_PENDING", 409, "A new time has already been proposed and is waiting for the patient's answer.");
      throw mapDbConflict(e) ?? e;
    }
    return this.dto((await this.repo.full(id))!, v);
  }

  /** The patient's answer. Accepting moves the appointment (payment untouched). Declining cancels it with a full refund. */
  async answerProposal(userId: string, id: string, accept: boolean) {
    const { v } = await this.access(userId, id, ["PATIENT"]);
    let lapsed = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        const seed = (await this.repo.full(id, tx))!;
        await this.lockDoctor(tx, seed.doctorId);
        const now = this.clock();
        const cur = (await this.repo.full(id, tx))!;
        const p = cur.rescheduleProposals[0];
        if (!p) throw new AppError("NO_PROPOSAL", 409, "There is no new time waiting for your answer.");
        if (p.expiresAt <= now || cur.status !== "CONFIRMED" || cur.startsAt <= now) {
          await tx.rescheduleProposal.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "EXPIRED", respondedAt: now } });
          lapsed = true;
          return;
        }
        const claimed = await tx.rescheduleProposal.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: accept ? "ACCEPTED" : "DECLINED", respondedAt: now } });
        if (claimed.count === 0) throw new AppError("STATE_CHANGED", 409, "This proposal was just changed. Refresh and try again.");
        if (accept) await this.applyMove(tx, cur, { startsAt: p.startsAt }, v, userId, now, "AGREED");
        else await this.transition(tx, cur, "CANCELLED", { actorId: userId, reason: "The patient declined the new time offered", cancelledBy: "PATIENT", cancelledLate: false });
        await this.audit.record({ actorId: userId, action: accept ? "appointment.proposal_accepted" : "appointment.proposal_declined", entity: "Appointment", entityId: id, metadata: { proposalId: p.id } }, undefined, tx);
      }, TX);
    } catch (e) {
      throw mapDbConflict(e) ?? e;
    }
    if (lapsed) throw new AppError("PROPOSAL_EXPIRED", 409, "That offer has expired. Your original appointment is unchanged.");
    return this.dto((await this.repo.full(id))!, v);
  }

  async withdrawProposal(userId: string, id: string) {
    const { v } = await this.access(userId, id, ["DOCTOR", "STAFF"]);
    const res = await this.prisma.rescheduleProposal.updateMany({ where: { appointmentId: id, status: "PENDING" }, data: { status: "WITHDRAWN", respondedAt: this.clock() } });
    if (res.count === 0) throw new AppError("NO_PROPOSAL", 409, "There is no open proposal for this appointment.");
    await this.audit.record({ actorId: userId, action: "appointment.proposal_withdrawn", entity: "Appointment", entityId: id });
    return this.dto((await this.repo.full(id))!, v);
  }

  /** Lets unanswered proposals lapse (the original appointment simply stands). Safe to run from several processes. */
  async expireProposals(now = this.clock()): Promise<number> {
    const r = await this.prisma.rescheduleProposal.updateMany({ where: { status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED", respondedAt: now } });
    return r.count;
  }

  // ───────────── Background work ─────────────
  /** Expires every hold whose deadline has passed. Safe to run from several processes at once. Returns how many expired. */
  async expireDueHolds(now = this.clock(), batch = 100): Promise<number> {
    let expired = 0;
    for (const due of await this.repo.dueHolds(now, batch)) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await this.lockDoctor(tx, due.doctorId);
          const res = await tx.slotReservation.findUnique({ where: { id: due.id }, include: { appointment: { select: { id: true } } } });
          if (!res || res.status !== "HELD" || !res.holdExpiresAt || res.holdExpiresAt > now) return; // someone else handled it
          const appt = res.appointment ? await this.repo.full(res.appointment.id, tx) : null;
          if (appt && (appt.status === "PENDING_PAYMENT" || appt.status === "PENDING_APPROVAL")) await this.transition(tx, appt, "EXPIRED", { actorId: null });
          else await tx.slotReservation.update({ where: { id: due.id }, data: { status: "EXPIRED" } });
          expired++;
        }, TX);
      } catch { /* one bad row must not stop the sweep; it is retried on the next run */ }
    }
    return expired;
  }

  // ───────────── Payment hand-off (called by the payments module, never by an HTTP route) ─────────────
  /**
   * Applies a payment that the server has VERIFIED (webhook or signature check). Handles the awkward cases:
   * a payment that arrives after the hold lapsed revives the booking only if the slot is still free, otherwise it
   * reports SLOT_LOST so the caller can refund. Idempotent for repeated deliveries.
   */
  async confirmPayment(appointmentId: string, now = this.clock()): Promise<PaymentOutcome> {
    const seed = await this.repo.full(appointmentId);
    if (!seed) throw notFound("Appointment not found");
    try {
      return await this.prisma.$transaction(async (tx): Promise<PaymentOutcome> => {
        await this.lockDoctor(tx, seed.doctorId);
        let a = (await this.repo.full(appointmentId, tx))!;
        if (["CONFIRMED", "PENDING_APPROVAL", "CHECKED_IN", "IN_PROGRESS", "COMPLETED"].includes(a.status)) return { outcome: "ALREADY_APPLIED" };
        if (["CANCELLED", "REJECTED", "NO_SHOW"].includes(a.status)) return { outcome: "NOT_PAYABLE", refundRequired: true };

        const doctor = await tx.doctor.findUniqueOrThrow({ where: { id: a.doctorId } });
        const target: AppointmentStatus = doctor.bookingMode === "INSTANT" ? "CONFIRMED" : "PENDING_APPROVAL";
        const approvalUntil = new Date(now.getTime() + hours(this.cfg.APPROVAL_WINDOW_HOURS));

        if (a.status === "PENDING_PAYMENT" && (!a.reservation.holdExpiresAt || a.reservation.holdExpiresAt > now)) {
          await this.transition(tx, a, target, { actorId: null, holdExpiresAt: approvalUntil });
          return { outcome: target as "CONFIRMED" | "PENDING_APPROVAL" };
        }

        // Late payment: the hold lapsed (and perhaps the expiry sweep has not run yet).
        if (a.status === "PENDING_PAYMENT") {
          await this.transition(tx, a, "EXPIRED", { actorId: null });
          a = (await this.repo.full(appointmentId, tx))!;
        }
        const slotLost = (): PaymentOutcome => ({ outcome: "SLOT_LOST", refundRequired: true });
        if (a.startsAt.getTime() < now.getTime() + minutes(this.cfg.MIN_LEAD_MINUTES)) return slotLost();
        const loc = await this.doctors.bookableLocations(a.doctorId, tx);
        const clinic = loc?.clinics.find((c) => c.id === a.clinicId);
        if (!loc || !clinic) return slotLost();
        try { await this.validateSlot(tx, a.doctorId, clinic, a.mode, a.startsAt, now); } catch { return slotLost(); }
        if (await this.repo.liveReservationOverlap(a.doctorId, a.startsAt, a.endsAt, now, tx)) return slotLost();

        const fresh = await tx.slotReservation.create({
          data: { doctorId: a.doctorId, startsAt: a.startsAt, endsAt: a.endsAt, status: target === "CONFIRMED" ? "CONFIRMED" : "HELD", holdExpiresAt: target === "CONFIRMED" ? null : approvalUntil },
        });
        const swapped = await tx.appointment.updateMany({ where: { id: a.id, status: "EXPIRED" }, data: { reservationId: fresh.id } });
        if (swapped.count === 0) throw new AppError("STATE_CHANGED", 409, "Appointment changed concurrently");
        await this.transition(tx, (await this.repo.full(a.id, tx))!, target, { actorId: null, holdExpiresAt: approvalUntil });
        return { outcome: target === "CONFIRMED" ? "REVIVED_CONFIRMED" : "REVIVED_PENDING_APPROVAL" };
      }, TX);
    } catch (e) {
      // The patient may have booked something else for this time meanwhile (person-overlap constraint).
      if (mapDbConflict(e)) return { outcome: "SLOT_LOST", refundRequired: true };
      throw e;
    }
  }

  // ───────────── Read-only facts for other modules (payments, notifications) ─────────────
  /** What the payments module needs to price an order or compute a refund. No clinical or contact data. */
  async paymentFacts(id: string, db: Db = this.prisma) {
    const a = await this.repo.full(id, db);
    if (!a) return null;
    return {
      id: a.id, status: a.status, mode: a.mode, paymentMode: a.paymentMode, feePaise: a.feePaise, startsAt: a.startsAt,
      cancelledBy: a.cancelledBy, cancelledLate: a.cancelledLate, patientUserId: a.patient.userId, doctorUserId: a.doctor.userId,
      doctorId: a.doctorId, holdExpiresAt: a.reservation.holdExpiresAt,
    };
  }
  /** What a notification may say about an appointment: when, with whom, where. Never the visit reason. */
  async notificationFacts(id: string) {
    const a = await this.repo.full(id);
    if (!a) return null;
    return {
      id: a.id, status: a.status, mode: a.mode, startsAt: a.startsAt, timezone: a.clinic.timezone, doctorName: a.doctor.displayName,
      clinicName: a.clinic.name, patientUserId: a.patient.userId, doctorUserId: a.doctor.userId,
    };
  }
  /** Confirmed appointments that start within the window; used to enqueue reminders. */
  upcomingConfirmed(from: Date, to: Date, take = 500) {
    return this.repo.confirmedStartingBetween(from, to, take);
  }

  // ───────────── Provider schedule changes ─────────────
  /**
   * Adds a leave block. If active appointments fall inside it, the doctor must choose: refuse (default, 409 with a
   * count) or cancel them (free, provider-initiated, refund-eligible). Appointments already in progress block leave.
   */
  async addLeave(userId: string, doctorId: string, input: { startsAt: Date; endsAt: Date; reason?: string; cancelConflicting: boolean }) {
    await this.availability.assertDoctorOwner({ userId }, doctorId);
    return this.prisma.$transaction(async (tx) => {
      await this.lockDoctor(tx, doctorId);
      const conflicts = await this.repo.activeOverlapping(doctorId, input.startsAt, input.endsAt, tx);
      if (conflicts.some((c) => c.status === "CHECKED_IN" || c.status === "IN_PROGRESS")) {
        throw new AppError("APPOINTMENT_IN_PROGRESS", 409, "A consultation in that period is already under way.");
      }
      if (conflicts.length && !input.cancelConflicting) {
        throw new AppError("SCHEDULE_CONFLICT", 409, `${conflicts.length} active appointment(s) fall inside this leave. Cancel them first or confirm cancellation.`, { conflicts: conflicts.length });
      }
      for (const c of conflicts) await this.transition(tx, c, "CANCELLED", { actorId: userId, cancelledBy: "DOCTOR", cancelledLate: false, reason: input.reason ?? "Doctor unavailable" });
      const exception = await this.availability.createException({ userId }, doctorId, input, tx);
      return { exception, cancelled: conflicts.length };
    }, TX);
  }

  // ───────────── Impact queries (used before suspending providers) ─────────────
  countUpcomingForDoctor(doctorId: string) {
    return this.repo.countUpcoming({ doctorId });
  }
  async countUpcomingForOrganization(organizationId: string) {
    const ids = (await this.repo.clinicIdsOfOrg(organizationId)).map((c) => c.id);
    return ids.length ? this.repo.countUpcoming({ clinicIds: ids }) : 0;
  }
}

export { ACTIVE_STATUSES };

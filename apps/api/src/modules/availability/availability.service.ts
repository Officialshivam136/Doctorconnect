import type { PrismaClient } from "@prisma/client";
import { AppError, conflict, notFound } from "../../platform/errors.js";
import type { Db } from "../../platform/db.js";
import { addDays, zonedToUtc } from "../../platform/time.js";
import type { AuditService } from "../audit/audit.service.js";
import type { DoctorsService } from "../doctors/doctors.service.js";
import type { OrganizationsService } from "../organizations/organizations.service.js";
import type { AvailabilityRepository } from "./availability.repository.js";
import { generateSlots, type RuleLike, type Slot } from "./slots.js";
import { toMinutes, type ExceptionInput, type RuleInput } from "./availability.validators.js";

export type Actor = { userId: string };

export class AvailabilityService {
  constructor(
    private prisma: PrismaClient,
    private repo: AvailabilityRepository,
    private doctors: DoctorsService,
    private orgs: OrganizationsService,
    private audit: AuditService,
    private cfg: { MIN_LEAD_MINUTES: number; BOOKING_HORIZON_DAYS: number; ONLINE_CONSULTS_ENABLED: boolean },
  ) {}

  // ───────────── Authorization ─────────────
  /** Doctors manage their own schedule; org owners/admins manage rules for branches of their own organization. */
  private async authorizeSchedule(actor: Actor, doctorId: string, clinicOrgId: string | null | undefined, { orgAllowed }: { orgAllowed: boolean }) {
    const own = await this.doctors.findByUserId(actor.userId);
    if (own?.id === doctorId) return;
    if (orgAllowed && clinicOrgId) {
      const role = await this.orgs.staffRole(actor.userId, clinicOrgId);
      if (role === "OWNER" || role === "ADMIN") return;
    }
    // Unknown doctor and "not yours" look the same.
    throw notFound("Doctor not found");
  }

  // ───────────── Weekly rules ─────────────
  async listRules(actor: Actor, doctorId: string) {
    await this.authorizeSchedule(actor, doctorId, undefined, { orgAllowed: false });
    return this.repo.rulesForDoctor(doctorId);
  }

  async createRule(actor: Actor, doctorId: string, input: RuleInput) {
    const link = await this.repo.doctorClinic(doctorId, input.clinicId);
    if (!link) throw notFound("Doctor is not linked to that location");
    await this.authorizeSchedule(actor, doctorId, link.clinic.organizationId, { orgAllowed: true });
    const startMinute = toMinutes(input.startTime), endMinute = toMinutes(input.endTime);
    await this.assertNoOverlap(doctorId, input.weekday, startMinute, endMinute);
    const rule = await this.repo.createRule({ doctorId, clinicId: input.clinicId, weekday: input.weekday, startMinute, endMinute, slotMinutes: input.slotMinutes, mode: input.mode });
    await this.audit.record({ actorId: actor.userId, action: "availability.rule_created", entity: "AvailabilityRule", entityId: rule.id, metadata: { doctorId } });
    return rule;
  }

  async updateRule(actor: Actor, doctorId: string, ruleId: string, patch: Partial<{ weekday: number; startTime: string; endTime: string; slotMinutes: number; mode: "IN_PERSON" | "ONLINE"; active: boolean }>) {
    const rule = await this.repo.rule(ruleId);
    if (!rule || rule.doctorId !== doctorId) throw notFound("Rule not found");
    await this.authorizeSchedule(actor, doctorId, rule.doctorClinic.clinic.organizationId, { orgAllowed: true });
    const next = {
      weekday: patch.weekday ?? rule.weekday,
      startMinute: patch.startTime ? toMinutes(patch.startTime) : rule.startMinute,
      endMinute: patch.endTime ? toMinutes(patch.endTime) : rule.endMinute,
      slotMinutes: patch.slotMinutes ?? rule.slotMinutes,
      mode: patch.mode ?? rule.mode,
      active: patch.active ?? rule.active,
    };
    if (next.endMinute - next.startMinute < next.slotMinutes) throw new AppError("VALIDATION_ERROR", 400, "The window must fit at least one slot");
    if (next.active) await this.assertNoOverlap(doctorId, next.weekday, next.startMinute, next.endMinute, ruleId);
    // Existing appointments are deliberately NOT touched: changing the schedule stops offering slots, it never
    // cancels what patients already hold. Use a leave block (with cancelConflicting) to clear a day.
    const updated = await this.repo.updateRule(ruleId, next);
    await this.audit.record({ actorId: actor.userId, action: "availability.rule_updated", entity: "AvailabilityRule", entityId: ruleId });
    return updated;
  }

  async deleteRule(actor: Actor, doctorId: string, ruleId: string) {
    const rule = await this.repo.rule(ruleId);
    if (!rule || rule.doctorId !== doctorId) throw notFound("Rule not found");
    await this.authorizeSchedule(actor, doctorId, rule.doctorClinic.clinic.organizationId, { orgAllowed: true });
    await this.repo.deleteRule(ruleId);
    await this.audit.record({ actorId: actor.userId, action: "availability.rule_deleted", entity: "AvailabilityRule", entityId: ruleId });
  }

  /** A doctor cannot be in two places (or two modes) at once: active windows on a weekday must not overlap. */
  private async assertNoOverlap(doctorId: string, weekday: number, start: number, end: number, ignoreId?: string) {
    const clash = (await this.repo.rulesForDoctor(doctorId)).find((r) => r.active && r.id !== ignoreId && r.weekday === weekday && r.startMinute < end && start < r.endMinute);
    if (clash) throw conflict("This window overlaps another active window on the same day", "SCHEDULE_OVERLAP");
  }

  // ───────────── Leave (exceptions) ─────────────
  async listLeave(actor: Actor, doctorId: string) {
    await this.authorizeSchedule(actor, doctorId, undefined, { orgAllowed: false });
    return this.repo.futureExceptions(doctorId);
  }

  /** Leave applies across all of a doctor's locations, so only the doctor can set it. */
  async assertCanManageLeave(actor: Actor, doctorId: string) {
    const own = await this.doctors.findByUserId(actor.userId);
    if (own?.id !== doctorId) throw notFound("Doctor not found");
  }

  createException(actor: Actor, doctorId: string, input: Pick<ExceptionInput, "startsAt" | "endsAt" | "reason">, db: Db) {
    return this.repo.createException({ doctorId, startsAt: input.startsAt, endsAt: input.endsAt, reason: input.reason }, db).then(async (x) => {
      await this.audit.record({ actorId: actor.userId, action: "availability.leave_created", entity: "AvailabilityException", entityId: x.id }, undefined, db);
      return x;
    });
  }

  async deleteLeave(actor: Actor, doctorId: string, exceptionId: string) {
    await this.assertCanManageLeave(actor, doctorId);
    const x = await this.repo.exception(exceptionId);
    if (!x || x.doctorId !== doctorId) throw notFound("Leave block not found");
    await this.repo.deleteException(exceptionId);
    await this.audit.record({ actorId: actor.userId, action: "availability.leave_deleted", entity: "AvailabilityException", entityId: exceptionId });
  }

  // ───────────── Slots ─────────────
  /** Rules for the doctor's currently bookable locations (a suspended doctor or unverified org offers nothing). */
  async rulesAt(doctorId: string, clinicIds: string[], db?: Db): Promise<RuleLike[]> {
    return (await this.repo.activeRules(doctorId, clinicIds, db)) as RuleLike[];
  }

  /** Real, currently-open slots for a doctor over `days` clinic-local dates (public). */
  async openSlots(doctorId: string, q: { date: string; days: number; clinicId?: string; mode?: "IN_PERSON" | "ONLINE" }, now = new Date()) {
    const loc = await this.doctors.bookableLocations(doctorId);
    if (!loc) throw notFound("Doctor not found");
    const clinics = loc.clinics.filter((c) => !q.clinicId || c.id === q.clinicId);
    if (q.clinicId && clinics.length === 0) throw notFound("Doctor not found");
    const rules = (await this.rulesAt(doctorId, clinics.map((c) => c.id))).filter((r) => (!q.mode || r.mode === q.mode) && (r.mode === "IN_PERSON" || this.cfg.ONLINE_CONSULTS_ENABLED));

    const horizonEnd = new Date(now.getTime() + this.cfg.BOOKING_HORIZON_DAYS * 86_400_000);
    const out: (Slot & { localDate: string; clinicId: string })[] = [];
    for (const clinic of clinics) {
      const cRules = rules.filter((r) => r.clinicId === clinic.id);
      if (!cRules.length) continue;
      const from = zonedToUtc(q.date, 0, clinic.timezone);
      const to = zonedToUtc(addDays(q.date, q.days), 0, clinic.timezone);
      const [exceptions, reservations] = await Promise.all([this.repo.exceptions(doctorId, from, to), this.repo.reservations(doctorId, from, to)]);
      for (let i = 0; i < q.days; i++) {
        const date = addDays(q.date, i);
        for (const s of generateSlots({ date, tz: clinic.timezone, rules: cRules, exceptions, reservations, now, leadMinutes: this.cfg.MIN_LEAD_MINUTES })) {
          if (s.startsAt <= horizonEnd) out.push({ ...s, localDate: date });
        }
      }
    }
    return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).map((s) => ({
      startsAt: s.startsAt, endsAt: s.endsAt, clinicId: s.clinicId, mode: s.mode, localDate: s.localDate,
    }));
  }

  /** Used by the appointment engine: everything it needs to validate one requested slot, read inside its transaction. */
  async scheduleFor(doctorId: string, clinicId: string, from: Date, to: Date, db: Db) {
    return {
      rules: await this.rulesAt(doctorId, [clinicId], db),
      exceptions: await this.repo.exceptions(doctorId, from, to, db),
    };
  }

  assertDoctorOwner(actor: Actor, doctorId: string) {
    return this.assertCanManageLeave(actor, doctorId);
  }
}


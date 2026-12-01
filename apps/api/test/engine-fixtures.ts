import type { MemberRole, Role } from "@prisma/client";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { expect } from "vitest";
import { addDays, localParts, zonedToUtc } from "../src/platform/time.js";
import { toMinutes } from "../src/modules/availability/availability.validators.js";
import { seedUser, type makeHarness } from "./helpers.js";

export type H = ReturnType<typeof makeHarness>;
export const IST = "Asia/Kolkata";

export const istDate = (offsetDays = 0) => addDays(localParts(new Date(), IST).date, offsetDays);
/** The UTC instant of HH:MM IST on (today + dayOffset). Use dayOffset >= 2 so slots clear the lead time. */
export const at = (dayOffset: number, hhmm: string) => zonedToUtc(istDate(dayOffset), toMinutes(hhmm), IST);

/** A bearer token for any user without paying for password hashing; the session is MFA-verified. */
export async function mint(h: H, userId: string, role: Role) {
  const session = await h.prisma.session.create({
    data: { userId, familyId: randomUUID(), tokenHash: randomUUID(), mfaVerified: true, expiresAt: new Date(Date.now() + 30 * 86_400_000) },
  });
  const token = jwt.sign({ role, sid: session.id, mfa: true }, h.cfg.JWT_ACCESS_SECRET, { subject: userId, expiresIn: 900, issuer: "doctorconnect" });
  return `Bearer ${token}`;
}

export async function makePatient(h: H) {
  const { user } = await seedUser(h.prisma, "PATIENT");
  const patient = await h.prisma.patient.findUniqueOrThrow({ where: { userId: user.id } });
  return { user, patient, bearer: await mint(h, user.id, "PATIENT") };
}

export async function ensureSpec(h: H) {
  // Prisma upserts are not atomic: concurrent fixtures can both try to create the row. The loser can ignore it.
  await h.prisma.specialization.upsert({ where: { slug: "general-physician" }, update: {}, create: { slug: "general-physician", nameEn: "General Physician" } }).catch(() => undefined);
}

export type DoctorOpts = {
  bookingMode?: "INSTANT" | "REQUEST"; fee?: number; onlineFee?: number | null; offersOnline?: boolean; payAtClinic?: boolean;
  orgId?: string; orgStatus?: "VERIFIED" | "SUBMITTED"; status?: "VERIFIED" | "SUBMITTED" | "SUSPENDED"; noRules?: boolean;
  clinicId?: string; timezone?: string; city?: string;
};

/**
 * A fictional, publicly bookable doctor at an independent clinic (or inside a verified organization).
 * Every weekday: IN_PERSON 09:00-13:00 (15-min slots) and ONLINE 14:00-16:00 (30-min slots).
 */
export async function makeDoctor(h: H, o: DoctorOpts = {}) {
  await ensureSpec(h);
  const { user } = await seedUser(h.prisma, "DOCTOR");
  const status = o.status ?? "VERIFIED";
  const doctor = await h.prisma.doctor.create({
    data: {
      userId: user.id, displayName: `Dr. Engine ${randomUUID().slice(0, 5)}`, yearsExperience: 8, languages: ["en"],
      consultationFeePaise: o.fee ?? 50000, onlineFeePaise: o.onlineFee === undefined ? 30000 : o.onlineFee, offersOnline: o.offersOnline ?? true,
      payAtClinicEnabled: o.payAtClinic ?? true, bookingMode: o.bookingMode ?? "INSTANT", verificationStatus: status, publiclyBookable: status === "VERIFIED",
    },
  });
  let clinic = o.clinicId ? await h.prisma.clinic.findUniqueOrThrow({ where: { id: o.clinicId } }) : null;
  clinic ??= await h.prisma.clinic.create({
    data: {
      organizationId: o.orgId ?? null, name: `Engine Clinic ${randomUUID().slice(0, 5)}`, addressLine: "Fictional Road", locality: "Sector 18",
      city: o.city ?? "Noida", state: "Uttar Pradesh", pincode: "201301", timezone: o.timezone ?? IST,
    },
  });
  await h.prisma.doctorClinic.create({ data: { doctorId: doctor.id, clinicId: clinic.id } });
  if (!o.noRules) {
    for (let weekday = 0; weekday <= 6; weekday++) {
      await h.prisma.availabilityRule.createMany({
        data: [
          { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 540, endMinute: 780, slotMinutes: 15, mode: "IN_PERSON" },
          { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 840, endMinute: 960, slotMinutes: 30, mode: "ONLINE" },
        ],
      });
    }
  }
  return { user, doctor, clinic, bearer: await mint(h, user.id, "DOCTOR") };
}

export async function makeVerifiedOrg(h: H, status: "VERIFIED" | "SUBMITTED" = "VERIFIED") {
  const owner = await seedUser(h.prisma, "CLINIC_ADMIN");
  const org = await h.prisma.organization.create({ data: { type: "CLINIC", name: `Engine Org ${randomUUID().slice(0, 5)}`, verificationStatus: status } });
  await h.prisma.organizationMember.create({ data: { organizationId: org.id, userId: owner.user.id, role: "OWNER" } });
  return { org, owner: owner.user, ownerBearer: await mint(h, owner.user.id, "CLINIC_ADMIN") };
}

export async function makeStaff(h: H, orgId: string, role: MemberRole, userRole: Role = "RECEPTIONIST") {
  const { user } = await seedUser(h.prisma, userRole);
  await h.prisma.organizationMember.create({ data: { organizationId: orgId, userId: user.id, role } });
  return { user, bearer: await mint(h, user.id, userRole) };
}

type BookBody = { doctorId: string; clinicId: string; startsAt: Date; mode?: "IN_PERSON" | "ONLINE"; paymentMode?: "ONLINE" | "PAY_AT_CLINIC"; dependentId?: string; reason?: string };
export const bookBody = (d: { doctor: { id: string }; clinic: { id: string } }, startsAt: Date, over: Partial<BookBody> = {}): BookBody =>
  ({ doctorId: d.doctor.id, clinicId: d.clinic.id, startsAt, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", ...over });

export const book = (h: H, bearer: string, body: object, key: string = randomUUID()) =>
  h.api().post("/api/v1/appointments").set("Authorization", bearer).set("Idempotency-Key", key).send(body);
export const act = (h: H, bearer: string, id: string, action: string, body: object = {}, key?: string) => {
  const r = h.api().post(`/api/v1/appointments/${id}/${action}`).set("Authorization", bearer);
  return (key ? r.set("Idempotency-Key", key) : r).send(body);
};

/** Inserts an appointment directly (bypassing the engine) for tests that need times in the past or odd states. */
export async function insertAppt(h: H, o: {
  doctorId: string; clinicId: string; patientId: string; startsAt: Date; status: "PENDING_PAYMENT" | "PENDING_APPROVAL" | "CONFIRMED" | "CHECKED_IN" | "IN_PROGRESS" | "COMPLETED" | "NO_SHOW" | "CANCELLED" | "EXPIRED";
  minutes?: number; holdExpiresAt?: Date | null; mode?: "IN_PERSON" | "ONLINE"; paymentMode?: "ONLINE" | "PAY_AT_CLINIC"; feePaise?: number; dependentId?: string; reason?: string;
}) {
  const endsAt = new Date(o.startsAt.getTime() + (o.minutes ?? 15) * 60_000);
  const held = o.status === "PENDING_PAYMENT" || o.status === "PENDING_APPROVAL";
  const resStatus = o.status === "CANCELLED" ? "RELEASED" : o.status === "EXPIRED" ? "EXPIRED" : held ? "HELD" : "CONFIRMED";
  const reservation = await h.prisma.slotReservation.create({
    data: { doctorId: o.doctorId, startsAt: o.startsAt, endsAt, status: resStatus, holdExpiresAt: held ? (o.holdExpiresAt ?? new Date(Date.now() + 600_000)) : null },
  });
  return h.prisma.appointment.create({
    data: {
      patientId: o.patientId, doctorId: o.doctorId, clinicId: o.clinicId, reservationId: reservation.id, mode: o.mode ?? "IN_PERSON",
      paymentMode: o.paymentMode ?? "PAY_AT_CLINIC", status: o.status, startsAt: o.startsAt, endsAt, feePaise: o.feePaise ?? 50000,
      dependentId: o.dependentId, reason: o.reason,
    },
  });
}

const ACTIVE = ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"];
const SETTLED = ["CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "NO_SHOW"];

/**
 * The engine's global invariants for one doctor. Called after every concurrency test: whatever the interleaving,
 *  (1) no two live reservations overlap, (2) every live reservation belongs to an appointment in a matching state,
 *  (3) every active appointment holds a live reservation, (4) no appointment shares a reservation.
 */
export async function assertInvariants(h: H, doctorId: string) {
  const live = await h.prisma.slotReservation.findMany({ where: { doctorId, status: { in: ["HELD", "CONFIRMED"] } }, orderBy: { startsAt: "asc" }, include: { appointment: true } });
  for (let i = 1; i < live.length; i++) expect(live[i]!.startsAt.getTime(), "live reservations overlap").toBeGreaterThanOrEqual(live[i - 1]!.endsAt.getTime());
  for (const r of live) {
    expect(r.appointment, `live reservation ${r.id} has no appointment`).toBeTruthy();
    const s = r.appointment!.status;
    if (r.status === "CONFIRMED") expect(SETTLED, `CONFIRMED reservation with ${s} appointment`).toContain(s);
    else expect(["PENDING_PAYMENT", "PENDING_APPROVAL"], `HELD reservation with ${s} appointment`).toContain(s);
  }
  const active = await h.prisma.appointment.findMany({ where: { doctorId, status: { in: ACTIVE as never[] } }, include: { reservation: true } });
  for (const a of active) expect(["HELD", "CONFIRMED"], `active ${a.status} appointment with ${a.reservation.status} reservation`).toContain(a.reservation.status);
}

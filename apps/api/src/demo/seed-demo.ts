import type { Prisma, PrismaClient } from "@prisma/client";
import type { Config } from "../platform/config.js";
import type { Logger } from "../platform/logger.js";
import { sealField } from "../platform/field-crypto.js";
import { hashPassword } from "../modules/auth/crypto.js";
import { DEMO_ACCOUNTS, DEMO_EMAIL_DOMAIN, DEMO_PASSWORD } from "./accounts.js";

/**
 * Fills an empty database with a believable, entirely fictional world for a public demo: verified doctors with schedules,
 * ratings, a patient with past and upcoming visits and an issued visit summary, a clinic organization, a doctor waiting
 * for verification, and a support request. Runs once (a marker row is written last, inside the same transaction, so a
 * half-finished run leaves nothing behind). Only called when DEMO_MODE is on.
 */
const MARKER = "demo.seeded";
type Tx = Prisma.TransactionClient;

const SPECIALIZATIONS = [
  ["general-physician", "General Physician", "सामान्य चिकित्सक"], ["pediatrics", "Pediatrician", "बाल रोग विशेषज्ञ"], ["gynecology", "Gynecologist", "स्त्री रोग विशेषज्ञ"],
  ["dermatology", "Dermatologist", "त्वचा रोग विशेषज्ञ"], ["cardiology", "Cardiologist", "हृदय रोग विशेषज्ञ"], ["orthopedics", "Orthopedic Surgeon", "हड्डी रोग विशेषज्ञ"],
  ["ent", "ENT Specialist", "ईएनटी विशेषज्ञ"], ["dentistry", "Dentist", "दंत चिकित्सक"], ["psychiatry", "Psychiatrist", "मनोचिकित्सक"], ["ophthalmology", "Ophthalmologist", "नेत्र रोग विशेषज्ञ"],
] as const;

/** A moment on the calendar day `offset` days from today in India, at hh:mm local time. */
const IST_MS = 5.5 * 3_600_000;
function at(offset: number, hh: number, mm = 0): Date {
  const ist = new Date(Date.now() + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + offset, hh, mm) - IST_MS);
}

type DoctorSeed = {
  key: string; name: string; spec: string; years: number; feeRupees: number; mode: "INSTANT" | "REQUEST"; clinic: string;
  status?: "VERIFIED" | "SUBMITTED"; reviews?: [number, string][]; email?: string;
};
const CLINICS: Record<string, { name: string; addressLine: string; locality: string; pincode: string; lat: number; lng: number; org?: boolean }> = {
  family: { name: "Sector 18 Family Care", addressLine: "Sample address, Sector 18", locality: "Sector 18", pincode: "201301", lat: 28.5708, lng: 77.3261, org: true },
  skin: { name: "Sector 62 Skin Clinic", addressLine: "Sample address, Sector 62", locality: "Sector 62", pincode: "201309", lat: 28.6208, lng: 77.3639 },
  women: { name: "Sector 137 Women's Health Centre", addressLine: "Sample address, Sector 137", locality: "Sector 137", pincode: "201305", lat: 28.5106, lng: 77.4044 },
  heart: { name: "Sector 50 Heart Care", addressLine: "Sample address, Sector 50", locality: "Sector 50", pincode: "201301", lat: 28.5712, lng: 77.3631 },
  dental: { name: "Sector 62 Dental Studio", addressLine: "Sample address, Sector 62", locality: "Sector 62", pincode: "201309", lat: 28.6249, lng: 77.3645 },
  ent: { name: "Sector 15 ENT Clinic", addressLine: "Sample address, Sector 15", locality: "Sector 15", pincode: "201301", lat: 28.5855, lng: 77.3119 },
};
const DOCTORS: DoctorSeed[] = [
  { key: "asha", name: "Dr. Asha Verma", spec: "general-physician", years: 9, feeRupees: 600, mode: "INSTANT", clinic: "family", email: DEMO_ACCOUNTS.find((a) => a.role === "DOCTOR")!.email, reviews: [[5, "Listened carefully and explained everything clearly."], [5, "Short wait and a clear plan."], [4, "Very thorough."]] },
  { key: "meera", name: "Dr. Meera Nair", spec: "pediatrics", years: 12, feeRupees: 700, mode: "INSTANT", clinic: "family", reviews: [[5, "Wonderful with children."], [5, "Calm and patient."]] },
  { key: "rohan", name: "Dr. Rohan Iyer", spec: "dermatology", years: 7, feeRupees: 800, mode: "REQUEST", clinic: "skin", reviews: [[4, "Helpful advice."], [3, "Good doctor but a long wait."]] },
  { key: "kavya", name: "Dr. Kavya Menon", spec: "gynecology", years: 14, feeRupees: 900, mode: "INSTANT", clinic: "women", reviews: [[5, "Respectful and reassuring."]] },
  { key: "imran", name: "Dr. Imran Qureshi", spec: "cardiology", years: 16, feeRupees: 1200, mode: "REQUEST", clinic: "heart", reviews: [[5, "Explained my reports patiently."], [4, "Knowledgeable."]] },
  { key: "neha", name: "Dr. Neha Gupta", spec: "dentistry", years: 6, feeRupees: 500, mode: "INSTANT", clinic: "dental", reviews: [[4, "Gentle and quick."]] },
  { key: "vikram", name: "Dr. Vikram Sethi", spec: "ent", years: 11, feeRupees: 750, mode: "INSTANT", clinic: "ent", status: "SUBMITTED" },
];

export async function ensureDemoData(prisma: PrismaClient, cfg: Pick<Config, "DATA_ENC_KEY" | "MFA_ENC_KEY">, log: Logger): Promise<boolean> {
  if (await prisma.auditLog.findFirst({ where: { action: MARKER } })) return false;
  const key = cfg.DATA_ENC_KEY ?? cfg.MFA_ENC_KEY;
  const passwordHash = await hashPassword(DEMO_PASSWORD);

  await prisma.$transaction(async (tx: Tx) => {
    for (const [slug, nameEn, nameHi] of SPECIALIZATIONS) await tx.specialization.upsert({ where: { slug }, update: {}, create: { slug, nameEn, nameHi } });

    // ── Accounts people can sign in to.
    const acct = async (role: string) => {
      const a = DEMO_ACCOUNTS.find((x) => x.role === role)!;
      return tx.user.create({ data: { email: a.email, fullName: a.fullName, role: a.role, status: "ACTIVE", passwordHash, ...(a.role === "PATIENT" && { patient: { create: { city: "Noida" } } }) } });
    };
    const patientUser = await acct("PATIENT");
    const doctorUser = await acct("DOCTOR");
    const clinicAdmin = await acct("CLINIC_ADMIN");
    const agent = await acct("SUPPORT_AGENT");
    await acct("PLATFORM_ADMIN");
    const patient = await tx.patient.findUniqueOrThrow({ where: { userId: patientUser.id } });

    // ── A verified clinic organization owned by the demo clinic administrator.
    const org = await tx.organization.create({ data: { type: "CLINIC", name: "Sector 18 Family Care (sample)", verificationStatus: "VERIFIED" } });
    await tx.organizationMember.create({ data: { organizationId: org.id, userId: clinicAdmin.id, role: "OWNER" } });

    // ── Clinics, doctors, schedules.
    const clinicIds: Record<string, string> = {};
    for (const [k, c] of Object.entries(CLINICS)) {
      const row = await tx.clinic.create({ data: { organizationId: c.org ? org.id : null, name: c.name, addressLine: c.addressLine, locality: c.locality, city: "Noida", state: "Uttar Pradesh", pincode: c.pincode, latitude: c.lat, longitude: c.lng } });
      clinicIds[k] = row.id;
    }
    const doctorIds: Record<string, string> = {};
    for (const d of DOCTORS) {
      const verified = (d.status ?? "VERIFIED") === "VERIFIED";
      const user = d.key === "asha" ? doctorUser : await tx.user.create({ data: { email: `${d.key}${DEMO_EMAIL_DOMAIN}`, fullName: d.name, role: "DOCTOR", status: "ACTIVE" } });
      const doctor = await tx.doctor.create({
        data: {
          userId: user.id, displayName: d.name, bio: "Sample profile for the DoctorConnect demo. Not a real doctor.", yearsExperience: d.years, languages: ["en", "hi"],
          consultationFeePaise: d.feeRupees * 100, bookingMode: d.mode, payAtClinicEnabled: true,
          verificationStatus: verified ? "VERIFIED" : "SUBMITTED", publiclyBookable: verified,
        },
      });
      doctorIds[d.key] = doctor.id;
      const spec = await tx.specialization.findUniqueOrThrow({ where: { slug: d.spec } });
      await tx.doctorSpecialization.create({ data: { doctorId: doctor.id, specializationId: spec.id, isPrimary: true } });
      await tx.doctorClinic.create({ data: { doctorId: doctor.id, clinicId: clinicIds[d.clinic]! } });
      await tx.doctorCredential.create({ data: { doctorId: doctor.id, type: "MEDICAL_REGISTRATION", registrationNo: `SAMPLE-${d.key.toUpperCase()}-001`, issuingBody: "Sample Medical Council", documentKey: `credentials/${doctor.id}/sample.pdf`, scanStatus: "CLEAN", scannedAt: new Date() } });
      await tx.doctorVerification.create({ data: { doctorId: doctor.id, status: verified ? "VERIFIED" : "SUBMITTED", notes: "SAMPLE DATA. NOT A REAL VERIFICATION." } });
      for (let weekday = 1; weekday <= 6; weekday++) {
        await tx.availabilityRule.createMany({
          data: [
            { doctorId: doctor.id, clinicId: clinicIds[d.clinic]!, weekday, startMinute: 9 * 60, endMinute: 13 * 60, slotMinutes: 15, mode: "IN_PERSON" },
            { doctorId: doctor.id, clinicId: clinicIds[d.clinic]!, weekday, startMinute: 16 * 60, endMinute: 19 * 60, slotMinutes: 15, mode: "IN_PERSON" },
          ],
        });
      }
    }

    // ── History: visits by fictional reviewers, with ratings, so search results show real averages.
    const reviewerPatients: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const u = await tx.user.create({ data: { email: `reviewer${i}${DEMO_EMAIL_DOMAIN}`, fullName: `Sample Reviewer ${i}`, role: "PATIENT", status: "ACTIVE", patient: { create: {} } } });
      reviewerPatients.push((await tx.patient.findUniqueOrThrow({ where: { userId: u.id } })).id);
    }
    const visit = async (doctorKey: string, patientId: string, startsAt: Date, status: "COMPLETED" | "CONFIRMED", extra: { dependentId?: string; minutes?: number } = {}) => {
      const d = DOCTORS.find((x) => x.key === doctorKey)!;
      const endsAt = new Date(startsAt.getTime() + (extra.minutes ?? 15) * 60_000);
      const reservation = await tx.slotReservation.create({ data: { doctorId: doctorIds[doctorKey]!, startsAt, endsAt, status: "CONFIRMED" } });
      return tx.appointment.create({
        data: {
          patientId, dependentId: extra.dependentId, doctorId: doctorIds[doctorKey]!, clinicId: clinicIds[d.clinic]!, reservationId: reservation.id, mode: "IN_PERSON",
          paymentMode: "PAY_AT_CLINIC", status, startsAt, endsAt, feePaise: d.feeRupees * 100,
        },
      });
    };
    let n = 0;
    for (const d of DOCTORS) {
      for (const [rating, comment] of d.reviews ?? []) {
        n++;
        const a = await visit(d.key, reviewerPatients[n % reviewerPatients.length]!, at(-6 - n, 10 + (n % 3), (n % 4) * 15), "COMPLETED");
        await tx.review.create({ data: { appointmentId: a.id, patientId: a.patientId, doctorId: a.doctorId, rating, comment, status: "PUBLISHED", createdAt: new Date(a.endsAt.getTime() + 3_600_000) } });
      }
    }

    // ── The demo patient's own record: a recent visit with an issued summary (not yet reviewed), a family visit, and an upcoming booking.
    const child = await tx.patientDependent.create({ data: { patientId: patient.id, fullName: "Aarav Rao", relationship: "CHILD", gender: "MALE" } });
    const recent = await visit("asha", patient.id, at(-3, 10, 30), "COMPLETED");
    await tx.prescription.create({
      data: {
        appointmentId: recent.id, doctorId: recent.doctorId, patientId: patient.id, status: "ISSUED", issuedAt: new Date(recent.endsAt.getTime() + 20 * 60_000),
        content: sealField(JSON.stringify({
          diagnosis: "Seasonal allergic rhinitis", advice: "Rest, fluids and avoid dust. Return if symptoms last more than a week.", followUpOn: at(11, 0).toISOString().slice(0, 10),
          medicines: [{ name: "Cetirizine 10 mg", dosage: "1 tablet", frequency: "Once at night", duration: "5 days", instructions: "After food" }],
        }), key),
        privateNotes: sealField("Sample private note: only the treating doctor can read this.", key),
      },
    });
    await visit("meera", patient.id, at(-5, 11, 0), "COMPLETED", { dependentId: child.id });
    const upcoming = await visit("asha", patient.id, at(2, 10, 0), "CONFIRMED");
    await visit("asha", reviewerPatients[0]!, at(2, 10, 15), "CONFIRMED");

    const vars = { startsAt: recent.startsAt.toISOString(), timezone: "Asia/Kolkata", doctor: "Dr. Asha Verma", clinic: CLINICS.family!.name, mode: "IN_PERSON" };
    await tx.notification.createMany({
      data: [
        { userId: patientUser.id, channel: "IN_APP", template: "prescription_ready", payload: { appointmentId: recent.id, ...vars }, status: "SENT", sentAt: new Date(), dedupeKey: `demo:rx:${recent.id}:IN_APP` },
        { userId: patientUser.id, channel: "IN_APP", template: "appointment_confirmed", payload: { appointmentId: upcoming.id, ...vars, startsAt: upcoming.startsAt.toISOString() }, status: "SENT", sentAt: new Date(), dedupeKey: `demo:conf:${upcoming.id}:IN_APP` },
      ],
    });

    // ── A support request waiting in the queue.
    const c = await tx.complaint.create({ data: { userId: patientUser.id, appointmentId: recent.id, category: "PAYMENT", subject: "Question about my receipt", assignedToId: agent.id } });
    await tx.complaintMessage.create({ data: { complaintId: c.id, authorId: patientUser.id, authorRole: "PATIENT", body: sealField("Could you send me a copy of the receipt for my recent visit?", key) } });

    await tx.auditLog.create({ data: { action: MARKER, entity: "System", metadata: { doctors: DOCTORS.length } } });
  }, { timeout: 120_000, maxWait: 20_000 });

  log.info({ doctors: DOCTORS.length }, "demo data created");
  return true;
}

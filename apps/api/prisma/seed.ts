/**
 * Development seed. ALL data here is fictional.
 * - Doctors are NOT verified and NOT bookable by default. Nothing here represents a real credential.
 * - SEED_DEMO_BOOKABLE=true marks demo doctors bookable so the UI can be exercised locally;
 *   each such doctor's name is suffixed "[DEMO]" and the verification note says it is seed data.
 * - Refuses to run in production.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/modules/auth/crypto.js";

if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed a production database");
const prisma = new PrismaClient();

const SPECIALIZATIONS = [
  ["general-physician", "General Physician", "सामान्य चिकित्सक"],
  ["pediatrics", "Pediatrician", "बाल रोग विशेषज्ञ"],
  ["gynecology", "Gynecologist", "स्त्री रोग विशेषज्ञ"],
  ["dermatology", "Dermatologist", "त्वचा रोग विशेषज्ञ"],
  ["cardiology", "Cardiologist", "हृदय रोग विशेषज्ञ"],
  ["orthopedics", "Orthopedic Surgeon", "हड्डी रोग विशेषज्ञ"],
  ["ent", "ENT Specialist", "ईएनटी विशेषज्ञ"],
  ["dentistry", "Dentist", "दंत चिकित्सक"],
  ["psychiatry", "Psychiatrist", "मनोचिकित्सक"],
  ["ophthalmology", "Ophthalmologist", "नेत्र रोग विशेषज्ञ"],
] as const;

async function main() {
  const bookable = process.env.SEED_DEMO_BOOKABLE === "true";

  for (const [slug, nameEn, nameHi] of SPECIALIZATIONS) {
    await prisma.specialization.upsert({ where: { slug }, update: {}, create: { slug, nameEn, nameHi } });
  }

  const adminPw = process.env.SEED_ADMIN_PASSWORD;
  if (adminPw) {
    const email = process.env.SEED_ADMIN_EMAIL ?? "admin@doctorconnect.test";
    await prisma.user.upsert({
      where: { email }, update: {},
      create: { email, fullName: "Demo Platform Admin", role: "PLATFORM_ADMIN", passwordHash: await hashPassword(adminPw) },
    });
  } else {
    console.warn("SEED_ADMIN_PASSWORD not set: skipping admin user");
  }

  const existingOrg = await prisma.organization.findFirst({ where: { name: "Demo Care Clinic (fictional)" } });
  if (existingOrg) return console.log("Seed data already present");

  const org = await prisma.organization.create({ data: { type: "CLINIC", name: "Demo Care Clinic (fictional)", ...(bookable && { verificationStatus: "VERIFIED" }) } });
  const clinic = await prisma.clinic.create({
    data: {
      organizationId: org.id, name: "Demo Care Clinic (fictional)", addressLine: "Sector 62 (fictional address)",
      locality: "Sector 62", city: "Noida", state: "Uttar Pradesh", pincode: "201309", latitude: 28.6208, longitude: 77.3639,
    },
  });

  const demoDoctors = [
    ["Aarav Demo", "general-physician", 8, 50000],
    ["Meera Sample", "pediatrics", 12, 70000],
    ["Kabir Example", "dermatology", 6, 80000],
  ] as const;

  for (const [name, spec, years, fee] of demoDoctors) {
    const email = `${name.split(" ")[0]!.toLowerCase()}.demo@doctorconnect.test`;
    const user = await prisma.user.upsert({
      where: { email }, update: {},
      create: { email, fullName: `Dr. ${name}`, role: "DOCTOR", passwordHash: await hashPassword(adminPw ?? "unused-demo-password-123") },
    });
    const doctor = await prisma.doctor.create({
      data: {
        userId: user.id, displayName: `Dr. ${name} [DEMO]`, bio: "Fictional demo profile for development. Not a real doctor.",
        yearsExperience: years, consultationFeePaise: fee, languages: ["en", "hi"], bookingMode: "INSTANT",
        verificationStatus: bookable ? "VERIFIED" : "DRAFT", publiclyBookable: bookable,
      },
    });
    if (bookable) {
      await prisma.doctorVerification.create({
        data: { doctorId: doctor.id, status: "VERIFIED", notes: "SEED DATA — NOT A REAL VERIFICATION" },
      });
    }
    const s = await prisma.specialization.findUniqueOrThrow({ where: { slug: spec } });
    await prisma.doctorSpecialization.create({ data: { doctorId: doctor.id, specializationId: s.id, isPrimary: true } });
    await prisma.doctorClinic.create({ data: { doctorId: doctor.id, clinicId: clinic.id } });
    for (const weekday of [1, 2, 3, 4, 5]) {
      await prisma.availabilityRule.create({
        data: { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 10 * 60, endMinute: 17 * 60, slotMinutes: 15 },
      });
    }
  }
  console.log(`Seeded fictional data (demo doctors bookable: ${bookable})`);
}

main().finally(() => prisma.$disconnect());

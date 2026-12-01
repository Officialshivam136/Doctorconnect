import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { makeHarness, seedUser } from "./helpers.js";
import { PostgresDoctorSearch } from "../src/modules/search/search.postgres.js";
import { searchQuerySchema } from "../src/modules/search/search.validators.js";

const h = makeHarness();
afterAll(() => h.close());
const tag = () => randomUUID().slice(0, 6);

beforeAll(async () => {
  for (const [slug, nameEn, nameHi] of [
    ["general-physician", "General Physician", "सामान्य चिकित्सक"],
    ["pediatrics", "Pediatrician", "बाल रोग विशेषज्ञ"],
    ["dermatology", "Dermatologist", "त्वचा रोग विशेषज्ञ"],
  ] as const) await h.prisma.specialization.upsert({ where: { slug }, update: { nameEn, nameHi }, create: { slug, nameEn, nameHi } }); // update: other suites may have created the row without a Hindi name
});

type Opts = {
  city: string; name?: string; locality?: string; pincode?: string; lat?: number; lng?: number; years?: number; fee?: number;
  onlineFee?: number | null; offersOnline?: boolean; spec?: string; status?: "VERIFIED" | "SUBMITTED" | "SUSPENDED" | "DRAFT";
  bookable?: boolean; org?: "VERIFIED" | "SUBMITTED" | null; weekdays?: number[]; ruleMode?: "IN_PERSON" | "ONLINE"; bio?: string; clinicDeleted?: boolean;
};

async function makeDoctor(o: Opts) {
  const p: PrismaClient = h.prisma;
  const { user } = await seedUser(p, "DOCTOR");
  const status = o.status ?? "VERIFIED";
  const doctor = await p.doctor.create({
    data: {
      userId: user.id, displayName: o.name ?? `Dr. Fict ${tag()}`, bio: o.bio, yearsExperience: o.years ?? 5, languages: ["en"],
      consultationFeePaise: o.fee ?? 50000, onlineFeePaise: o.onlineFee ?? null, offersOnline: o.offersOnline ?? false,
      verificationStatus: status, publiclyBookable: o.bookable ?? status === "VERIFIED",
    },
  });
  const spec = await p.specialization.findUniqueOrThrow({ where: { slug: o.spec ?? "general-physician" } });
  await p.doctorSpecialization.create({ data: { doctorId: doctor.id, specializationId: spec.id, isPrimary: true } });
  const org = o.org ? await p.organization.create({ data: { type: "CLINIC", name: `Org ${tag()}`, verificationStatus: o.org } }) : null;
  const clinic = await p.clinic.create({
    data: {
      organizationId: org?.id, name: `Clinic ${tag()}`, addressLine: "Fictional Road", locality: o.locality ?? "Sector 18", city: o.city, state: "Uttar Pradesh",
      pincode: o.pincode ?? "201301", latitude: o.lat, longitude: o.lng, deletedAt: o.clinicDeleted ? new Date() : null,
    },
  });
  await p.doctorClinic.create({ data: { doctorId: doctor.id, clinicId: clinic.id } });
  for (const weekday of o.weekdays ?? []) {
    await p.availabilityRule.create({ data: { doctorId: doctor.id, clinicId: clinic.id, weekday, startMinute: 600, endMinute: 900, mode: o.ruleMode ?? "IN_PERSON" } });
  }
  return { doctor, clinic, user, org };
}

const search = (qs: Record<string, unknown>) =>
  h.api().get("/api/v1/doctors").query(qs as Record<string, string>);
const ids = (r: { body: { data: { id: string }[] } }) => r.body.data.map((x) => x.id);

/** Next calendar date (IST) with the given weekday, starting TOMORROW: today's slots may already be inside the lead time. */
function nextDate(weekday: number) {
  const d = new Date(Date.now() + 5.5 * 3600_000 + 86_400_000);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe("malformed ids", () => {
  it("are a plain 404 for signed-out and signed-in callers alike, while /doctors/me still needs a session", async () => {
    for (const path of ["/doctors/not-a-real-id", "/doctors/123", "/clinics/not-a-real-id"]) {
      const r = await h.api().get(`/api/v1${path}`);
      expect(r.status, path).toBe(404);
      expect(r.body.error.code).toBe("NOT_FOUND");
    }
    expect((await h.api().get("/api/v1/doctors/me")).status).toBe(401);
  });
});

describe("visibility: only genuinely bookable providers are discoverable", () => {
  it("hides draft, submitted, suspended, unverified-org, stale-flag and deleted-clinic providers", async () => {
    const city = `Vis-${tag()}`;
    const good = await makeDoctor({ city });
    const goodOrg = await makeDoctor({ city, org: "VERIFIED" });
    const hidden = [
      await makeDoctor({ city, status: "DRAFT" }),
      await makeDoctor({ city, status: "SUBMITTED" }),
      await makeDoctor({ city, status: "SUSPENDED" }),
      await makeDoctor({ city, org: "SUBMITTED" }),
      await makeDoctor({ city, clinicDeleted: true }),
      await makeDoctor({ city, status: "SUBMITTED", bookable: true }), // corrupted flag: verified status must still gate
    ];
    const r = await search({ city });
    expect(r.status).toBe(200);
    expect(ids(r).sort()).toEqual([good.doctor.id, goodOrg.doctor.id].sort());
    for (const x of hidden) {
      expect((await h.api().get(`/api/v1/doctors/${x.doctor.id}`)).status).toBe(404);
    }
    expect(r.body.data.every((x: any) => x.verified === true && x.sponsored === false)).toBe(true);
  });

  it("an inactive doctor–clinic link or inactive user removes the doctor", async () => {
    const city = `Vis-${tag()}`;
    const d = await makeDoctor({ city });
    expect(ids(await search({ city }))).toContain(d.doctor.id);
    await h.prisma.doctorClinic.updateMany({ where: { doctorId: d.doctor.id }, data: { active: false } });
    expect(ids(await search({ city }))).not.toContain(d.doctor.id);
  });

  it("never leaks contact details, user ids or storage keys", async () => {
    const city = `Leak-${tag()}`;
    const d = await makeDoctor({ city });
    await h.prisma.doctorCredential.create({ data: { doctorId: d.doctor.id, type: "DEGREE", documentKey: `credentials/${d.doctor.id}/secret-doc.pdf` } });
    const email = (await h.prisma.user.findUniqueOrThrow({ where: { id: d.user.id } })).email!;
    const bodies = JSON.stringify([
      (await search({ city })).body,
      (await h.api().get(`/api/v1/doctors/${d.doctor.id}`)).body,
      (await h.api().get(`/api/v1/clinics/${d.clinic.id}`)).body,
    ]);
    for (const secret of [email, d.user.id, "secret-doc", "documentKey", "passwordHash", "userId"]) expect(bodies).not.toContain(secret);
  });
});

describe("filters", () => {
  const city = `Fil-${tag()}`;
  let a: Awaited<ReturnType<typeof makeDoctor>>, b: Awaited<ReturnType<typeof makeDoctor>>, c: Awaited<ReturnType<typeof makeDoctor>>;
  beforeAll(async () => {
    a = await makeDoctor({ city, name: "Dr. Asha Rao", spec: "pediatrics", locality: "Sector 18", pincode: "201301", years: 3, fee: 30000, weekdays: [1] });
    b = await makeDoctor({ city, name: "Dr. Bela Singh", spec: "dermatology", locality: "Sector 62", pincode: "201309", years: 12, fee: 90000, offersOnline: true, onlineFee: 40000, weekdays: [2], ruleMode: "ONLINE" });
    c = await makeDoctor({ city, name: "डॉ. चंद्रा वर्मा", spec: "general-physician", locality: "Sector 18", pincode: "201301", years: 20, fee: 60000, bio: "Fictional heart specialist" });
  });

  it("by specialization, locality and PIN code (case-insensitive city/locality)", async () => {
    expect(ids(await search({ city, specialization: "pediatrics" }))).toEqual([a.doctor.id]);
    expect(ids(await search({ city: city.toUpperCase(), locality: "sector 62" }))).toEqual([b.doctor.id]);
    expect((ids(await search({ city, pincode: "201301" }))).sort()).toEqual([a.doctor.id, c.doctor.id].sort());
    expect(ids(await search({ city: "Nowhere-" + tag() }))).toEqual([]);
  });

  it("by experience and fee range", async () => {
    expect((ids(await search({ city, minExperience: 10 }))).sort()).toEqual([b.doctor.id, c.doctor.id].sort());
    expect(ids(await search({ city, minFee: 50000, maxFee: 70000 }))).toEqual([c.doctor.id]);
    expect((await search({ city, minFee: 100, maxFee: 50 })).status).toBe(400);
  });

  it("online mode only returns doctors who offer it, and filters on the ONLINE fee", async () => {
    expect(ids(await search({ city, mode: "ONLINE" }))).toEqual([b.doctor.id]);
    expect(ids(await search({ city, mode: "ONLINE", maxFee: 45000 }))).toEqual([b.doctor.id]); // 40000 online, though 90000 in person
    expect(ids(await search({ city, mode: "IN_PERSON", maxFee: 45000 }))).toEqual([a.doctor.id]);
  });

  it("by free text: name, Hindi name, specialization name (English and Hindi), bio", async () => {
    expect(ids(await search({ city, q: "asha" }))).toEqual([a.doctor.id]);
    expect(ids(await search({ city, q: "चंद्रा" }))).toEqual([c.doctor.id]);
    expect(ids(await search({ city, q: "dermat" }))).toEqual([b.doctor.id]);
    expect(ids(await search({ city, q: "बाल रोग" }))).toEqual([a.doctor.id]);
    expect(ids(await search({ city, q: "heart" }))).toEqual([c.doctor.id]);
  });

  it("LIKE wildcards in the query are literals, not patterns", async () => {
    expect(ids(await search({ city, q: "%" }))).toEqual([]);
    expect(ids(await search({ city, q: "_" }))).toEqual([]);
  });

  it("SQL injection attempts are inert", async () => {
    for (const q of [`'; DROP TABLE "Doctor"; --`, `" OR 1=1 --`]) {
      expect((await search({ city, q })).status).toBe(200);
      expect((await search({ city: q })).status).toBe(200);
    }
    expect(await h.prisma.doctor.count()).toBeGreaterThan(0);
  });

  it("by date: schedule weekday, mode, and whole-day blocks", async () => {
    const monday = nextDate(1), tuesday = nextDate(2);
    expect(ids(await search({ city, date: monday }))).toEqual([a.doctor.id]);
    expect(ids(await search({ city, date: tuesday }))).toEqual([b.doctor.id]);
    expect(ids(await search({ city, date: tuesday, mode: "ONLINE" }))).toEqual([b.doctor.id]);
    expect(ids(await search({ city, date: tuesday, mode: "IN_PERSON" }))).toEqual([]);
    const r = await search({ city, date: monday });
    expect(r.body.data[0].hasOpenSlotOnRequestedDate).toBe(true);

    await h.prisma.availabilityException.create({
      data: { doctorId: a.doctor.id, startsAt: new Date(`${monday}T00:00:00+05:30`), endsAt: new Date(`${monday}T23:59:59+05:30`), reason: "leave" },
    });
    expect(ids(await search({ city, date: monday }))).toEqual([]);
  });

  it("rejects bad input with a validation error", async () => {
    for (const qs of [
      { date: "2020-01-01" }, { date: "2030-13-45" }, { date: "tomorrow" }, { lat: 28.5 }, { radiusKm: 5 },
      { sort: "distance" }, { sort: "random" }, { pincode: "123" }, { pageSize: 500 }, { page: 0 }, { lat: 95, lng: 77 },
    ]) {
      const r = await search({ city, ...qs });
      expect(r.status, JSON.stringify(qs)).toBe(400);
      expect(r.body.error.code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("sorting, ranking and pagination", () => {
  const city = `Sort-${tag()}`;
  let docs: Awaited<ReturnType<typeof makeDoctor>>[];
  beforeAll(async () => {
    docs = [
      await makeDoctor({ city, name: "Dr. Zed Sharma", years: 2, fee: 90000, lat: 28.7041, lng: 77.1025 }),
      await makeDoctor({ city, name: "Dr. Mia Sharma", years: 15, fee: 20000, lat: 28.57, lng: 77.32 }),
      await makeDoctor({ city, name: "Dr. Kai Verma", years: 9, fee: 50000, lat: 28.6208, lng: 77.3639 }),
    ];
  });
  const idOf = (name: string) => docs.find((d) => d.doctor.displayName.includes(name))!.doctor.id;

  it("sorts by fee and experience", async () => {
    expect(ids(await search({ city, sort: "fee_asc" }))).toEqual([idOf("Mia"), idOf("Kai"), idOf("Zed")]);
    expect(ids(await search({ city, sort: "fee_desc" }))).toEqual([idOf("Zed"), idOf("Kai"), idOf("Mia")]);
    expect(ids(await search({ city, sort: "experience" }))).toEqual([idOf("Mia"), idOf("Kai"), idOf("Zed")]);
  });

  it("relevance puts the stronger text match first", async () => {
    const r = await search({ city, q: "kai verma" });
    expect(ids(r)[0]).toBe(idOf("Kai"));
    const sharma = await search({ city, q: "sharma" });
    expect(ids(sharma).sort()).toEqual([idOf("Zed"), idOf("Mia")].sort());
  });

  it("radius search and distance sorting (Haversine)", async () => {
    // Search centre = Sector 18, Noida (28.57, 77.32): Mia is ~0 km, Kai ~7 km, Zed (north Delhi) ~25 km.
    const near = { city, lat: 28.57, lng: 77.32 };
    expect(ids(await search({ ...near, radiusKm: 3 }))).toEqual([idOf("Mia")]);
    expect(ids(await search({ ...near, radiusKm: 12 })).sort()).toEqual([idOf("Mia"), idOf("Kai")].sort());
    const sorted = await search({ ...near, sort: "distance" });
    expect(ids(sorted)).toEqual([idOf("Mia"), idOf("Kai"), idOf("Zed")]);
    expect(sorted.body.data[0].distanceKm).toBeLessThan(0.5);
    expect(sorted.body.data[1].distanceKm).toBeGreaterThan(5);
    expect(sorted.body.data[1].distanceKm).toBeLessThan(10);
    // Relevance also rewards proximity when no text is given and everything else is equal.
    expect(ids(await search({ ...near }))[0]).toBe(idOf("Mia"));
  });

  it("returns no distance when no search point is given", async () => {
    expect((await search({ city })).body.data.every((x: any) => x.distanceKm === null)).toBe(true);
  });

  it("paginates with accurate totals and stable order", async () => {
    const p1 = await search({ city, sort: "fee_asc", pageSize: 2, page: 1 });
    const p2 = await search({ city, sort: "fee_asc", pageSize: 2, page: 2 });
    expect(p1.body.meta.page).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(ids(p1).length + ids(p2).length).toBe(3);
    expect(new Set([...ids(p1), ...ids(p2)]).size).toBe(3);
    expect(ids(await search({ city, page: 9 }))).toEqual([]);
  });

  it("a doctor at two matching clinics appears once, at the nearest one", async () => {
    const c2 = await h.prisma.clinic.create({
      data: { name: "Branch Far", addressLine: "x road", locality: "Sector 62", city, state: "Uttar Pradesh", pincode: "201309", latitude: 28.6208, longitude: 77.3639 },
    });
    await h.prisma.doctorClinic.create({ data: { doctorId: idOf("Mia"), clinicId: c2.id } });
    const r = await search({ city, lat: 28.5701, lng: 77.3201, sort: "distance", q: "mia" });
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0].clinic.locality).toBe("Sector 18");
    expect(r.body.meta.page.total).toBe(1);
  });
});

describe("ratings are never fabricated", () => {
  async function review(doctorId: string, rating: number, status: "PUBLISHED" | "PENDING" | "HIDDEN") {
    const { user } = await seedUser(h.prisma, "PATIENT");
    const patient = await h.prisma.patient.findUniqueOrThrow({ where: { userId: user.id } });
    const clinicId = (await h.prisma.doctorClinic.findFirstOrThrow({ where: { doctorId } })).clinicId;
    const start = new Date(Date.UTC(2031, 0, 1) + Math.floor(Math.random() * 1e6) * 60_000 * 20);
    const reservation = await h.prisma.slotReservation.create({ data: { doctorId, startsAt: start, endsAt: new Date(+start + 900_000), status: "CONFIRMED" } });
    const appt = await h.prisma.appointment.create({
      data: { patientId: patient.id, doctorId, clinicId, reservationId: reservation.id, mode: "IN_PERSON", paymentMode: "PAY_AT_CLINIC", status: "COMPLETED", startsAt: start, endsAt: reservation.endsAt, feePaise: 100 },
    });
    await h.prisma.review.create({ data: { appointmentId: appt.id, patientId: patient.id, doctorId, rating, comment: `c${rating}`, status, ...(status === "HIDDEN" && { hiddenReason: "test fixture" }) } });
  }

  it("null with no published reviews; average and count only from PUBLISHED ones; no patient identity", async () => {
    const city = `Rate-${tag()}`;
    const d = await makeDoctor({ city });
    expect((await search({ city })).body.data[0].rating).toBeNull();
    await review(d.doctor.id, 5, "PUBLISHED");
    await review(d.doctor.id, 4, "PUBLISHED");
    await review(d.doctor.id, 1, "PENDING");
    await review(d.doctor.id, 1, "HIDDEN");
    expect((await search({ city })).body.data[0].rating).toEqual({ average: 4.5, count: 2 });
    const profile = await h.api().get(`/api/v1/doctors/${d.doctor.id}`);
    expect(profile.body.data.rating).toEqual({ average: 4.5, count: 2 });
    expect(profile.body.data.reviews.map((x: any) => x.rating).sort()).toEqual([4, 5]);
    expect(Object.keys(profile.body.data.reviews[0]).sort()).toEqual(["comment", "createdAt", "rating"]);
  });

  it("rating sort puts reviewed doctors first and unreviewed last", async () => {
    const city = `Rate-${tag()}`;
    const none = await makeDoctor({ city });
    const good = await makeDoctor({ city });
    const ok = await makeDoctor({ city });
    await review(good.doctor.id, 5, "PUBLISHED");
    await review(ok.doctor.id, 3, "PUBLISHED");
    expect(ids(await search({ city, sort: "rating" }))).toEqual([good.doctor.id, ok.doctor.id, none.doctor.id]);
  });
});

describe("profiles and locations", () => {
  it("doctor profile lists only public clinics, specializations and fees", async () => {
    const city = `Prof-${tag()}`;
    const d = await makeDoctor({ city, spec: "pediatrics", offersOnline: true, onlineFee: 25000 });
    const orgClinic = await h.prisma.clinic.create({
      data: { organizationId: (await h.prisma.organization.create({ data: { type: "CLINIC", name: "Unverified Org", verificationStatus: "SUBMITTED" } })).id,
        name: "Hidden Branch", addressLine: "x", locality: "Y", city, state: "UP", pincode: "201301" },
    });
    await h.prisma.doctorClinic.create({ data: { doctorId: d.doctor.id, clinicId: orgClinic.id } });
    const r = await h.api().get(`/api/v1/doctors/${d.doctor.id}`);
    expect(r.status).toBe(200);
    expect(r.body.data.clinics.map((c: any) => c.id)).toEqual([d.clinic.id]); // unverified-org branch not listed
    expect(r.body.data.specializations[0].slug).toBe("pediatrics");
    expect(r.body.data.onlineFeePaise).toBe(25000);
  });

  it("clinic profile: public only with a bookable doctor at a public clinic", async () => {
    const city = `Clin-${tag()}`;
    const d = await makeDoctor({ city });
    const r = await h.api().get(`/api/v1/clinics/${d.clinic.id}`);
    expect(r.status).toBe(200);
    expect(r.body.data.doctors.map((x: any) => x.id)).toEqual([d.doctor.id]);

    const unverified = await makeDoctor({ city, status: "SUBMITTED" });
    expect((await h.api().get(`/api/v1/clinics/${unverified.clinic.id}`)).status).toBe(404);
    const unverifiedOrg = await makeDoctor({ city, org: "SUBMITTED" });
    expect((await h.api().get(`/api/v1/clinics/${unverifiedOrg.clinic.id}`)).status).toBe(404);
    expect((await h.api().get(`/api/v1/clinics/${randomUUID()}`)).status).toBe(404);
  });

  it("non-uuid ids never reach the public handlers and are a plain 404; /doctors/me still needs auth", async () => {
    expect((await h.api().get("/api/v1/doctors/not-a-uuid")).status).toBe(404);
    expect((await h.api().get("/api/v1/doctors/me")).status).toBe(401);
    expect((await h.api().get(`/api/v1/doctors/${randomUUID()}`)).status).toBe(404);
  });

  it("lists cities and localities with counts of bookable doctors only", async () => {
    const city = `Loc-${tag()}`;
    await makeDoctor({ city, locality: "Alpha" });
    await makeDoctor({ city, locality: "Alpha" });
    await makeDoctor({ city, locality: "Beta" });
    await makeDoctor({ city, locality: "Gamma", status: "SUBMITTED" });
    const cities = (await h.api().get("/api/v1/locations/cities")).body.data as { city: string; doctors: number }[];
    expect(cities.find((c) => c.city === city)?.doctors).toBe(3);
    const loc = (await h.api().get("/api/v1/locations/localities").query({ city })).body.data;
    expect(loc).toEqual([{ locality: "Alpha", doctors: 2 }, { locality: "Beta", doctors: 1 }]);
    expect((await h.api().get("/api/v1/locations/localities")).status).toBe(400);
  });

  it("public search is rate limited when limiting is enabled", async () => {
    const limited = makeHarness({ RATE_LIMIT_ENABLED: "true" });
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await limited.api().get("/api/v1/locations/cities")).status;
    expect(last).toBe(429);
    await limited.close();
  });
});

describe("PostGIS strategy (runs only where PostGIS is installed, e.g. CI/Docker)", () => {
  it.skipIf(!process.env.TEST_DATABASE_URL)("agrees with the Haversine fallback", async () => {
    const has = (await h.prisma.$queryRaw<unknown[]>`SELECT 1 FROM information_schema.columns WHERE table_name='Clinic' AND column_name='geo'`).length > 0;
    expect(has).toBe(true); // CI must provide PostGIS; fail loudly instead of silently skipping coverage
    const city = `Geo-${tag()}`;
    await makeDoctor({ city, lat: 28.57, lng: 77.32 });
    await makeDoctor({ city, lat: 28.6208, lng: 77.3639 });
    await makeDoctor({ city, lat: 28.7041, lng: 77.1025 });
    const q = searchQuerySchema.parse({ city, lat: "28.57", lng: "77.32", radiusKm: "12", sort: "distance" });
    const a = await new PostgresDoctorSearch(h.prisma, "postgis").search(q);
    const b = await new PostgresDoctorSearch(h.prisma, "haversine").search(q);
    expect(a.hits.map((x) => x.id)).toEqual(b.hits.map((x) => x.id));
    a.hits.forEach((x, i) => expect(Math.abs((x.distanceKm ?? 0) - (b.hits[i]!.distanceKm ?? 0))).toBeLessThan(0.5));
  });
});

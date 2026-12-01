import { Prisma, type PrismaClient } from "@prisma/client";
import type { DoctorSearchEngine, SearchHit, SearchPage } from "./search.engine.js";
import type { SearchQuery } from "./search.validators.js";

/**
 * Visibility rule in SQL (aliases d=Doctor, c=Clinic, o=Organization). Deliberately re-checks the underlying facts
 * instead of trusting only Doctor.publiclyBookable, so a stale flag can never expose an unverified provider.
 */
export const VISIBLE = Prisma.sql`
  d."publiclyBookable" = true AND d."verificationStatus" = 'VERIFIED' AND d."deletedAt" IS NULL
  AND c."deletedAt" IS NULL
  AND (c."organizationId" IS NULL OR (o."verificationStatus" = 'VERIFIED' AND o."deletedAt" IS NULL))`;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

type Row = {
  id: string; name: string; bio: string | null; years: number; languages: string[]; fee: number; online_fee: number | null;
  offers_online: boolean; booking_mode: "INSTANT" | "REQUEST"; clinic_id: string; clinic_name: string; locality: string; city: string;
  pincode: string; address: string; latitude: number | null; longitude: number | null; distance_m: number | null;
  has_schedule: boolean; avg_rating: number | null; review_count: number; total: number;
};

export type GeoStrategy = "auto" | "haversine" | "postgis";

export type SearchPolicy = { minLeadMinutes: number; horizonDays: number; onlineEnabled?: boolean };

export class PostgresDoctorSearch implements DoctorSearchEngine {
  private postgis: boolean | undefined;
  constructor(private prisma: PrismaClient, private strategy: GeoStrategy = "auto", private policy: SearchPolicy = { minLeadMinutes: 30, horizonDays: 60 }) {}

  private async usePostgis() {
    if (this.strategy !== "auto") return this.strategy === "postgis";
    this.postgis ??= (await this.prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM information_schema.columns WHERE table_name = 'Clinic' AND column_name = 'geo'`).length > 0;
    return this.postgis;
  }

  async search(q: SearchQuery): Promise<SearchPage> {
    const postgis = await this.usePostgis();
    const hasPoint = q.lat !== undefined && q.lng !== undefined;
    const point = hasPoint ? Prisma.sql`ST_SetSRID(ST_MakePoint(${q.lng}, ${q.lat}), 4326)::geography` : null;

    // Distance in metres from the search point to the clinic, or NULL when unknown.
    const dist = !hasPoint
      ? Prisma.sql`NULL::float8`
      : postgis
        ? Prisma.sql`ST_Distance(c."geo", ${point})::float8`
        : Prisma.sql`(6371000 * 2 * asin(sqrt(least(1,
            power(sin(radians(c."latitude" - ${q.lat}) / 2), 2) +
            cos(radians(${q.lat})) * cos(radians(c."latitude")) * power(sin(radians(c."longitude" - ${q.lng}) / 2), 2)))))::float8`;

    const where: Prisma.Sql[] = [VISIBLE];

    // Free text: FTS on name+bio, name substring (FTS "simple" has no prefix matching), or specialization name.
    let relevance = Prisma.sql`0::float8`;
    if (q.q) {
      const like = `%${escapeLike(q.q)}%`;
      const specMatch = Prisma.sql`EXISTS (SELECT 1 FROM "DoctorSpecialization" ds JOIN "Specialization" s ON s.id = ds."specializationId"
        WHERE ds."doctorId" = d.id AND (s."nameEn" ILIKE ${like} OR s."nameHi" ILIKE ${like} OR s.slug ILIKE ${like}))`;
      const fts = Prisma.sql`d."searchVector" @@ websearch_to_tsquery('simple', ${q.q})`;
      where.push(Prisma.sql`(${fts} OR d."displayName" ILIKE ${like} OR ${specMatch})`);
      relevance = Prisma.sql`(CASE WHEN ${fts} THEN ts_rank(d."searchVector", websearch_to_tsquery('simple', ${q.q})) ELSE 0 END
        + CASE WHEN d."displayName" ILIKE ${like} THEN 0.5 ELSE 0 END + CASE WHEN ${specMatch} THEN 0.4 ELSE 0 END)::float8`;
    }

    if (q.specialization) {
      where.push(Prisma.sql`EXISTS (SELECT 1 FROM "DoctorSpecialization" ds JOIN "Specialization" s ON s.id = ds."specializationId"
        WHERE ds."doctorId" = d.id AND s.slug = ${q.specialization})`);
    }
    if (q.city) where.push(Prisma.sql`lower(c."city") = lower(${q.city})`);
    if (q.locality) where.push(Prisma.sql`lower(c."locality") = lower(${q.locality})`);
    if (q.pincode) where.push(Prisma.sql`c."pincode" = ${q.pincode}`);

    if (hasPoint && q.radiusKm !== undefined) {
      if (!postgis) {
        // Index-friendly bounding box ahead of the exact Haversine test (1 degree latitude is about 111.32 km).
        const dLat = q.radiusKm / 111.32;
        const cosLat = Math.max(0.01, Math.cos((q.lat! * Math.PI) / 180));
        const dLng = Math.min(180, q.radiusKm / (111.32 * cosLat));
        where.push(Prisma.sql`c."latitude" BETWEEN ${q.lat! - dLat} AND ${q.lat! + dLat} AND c."longitude" BETWEEN ${q.lng! - dLng} AND ${q.lng! + dLng}`);
      }
      where.push(postgis
        ? Prisma.sql`ST_DWithin(c."geo", ${point}, ${q.radiusKm * 1000})`
        : Prisma.sql`${dist} <= ${q.radiusKm * 1000}`);
    }

    // The fee a patient would actually pay for the requested mode.
    const fee = q.mode === "ONLINE" ? Prisma.sql`COALESCE(d."onlineFeePaise", d."consultationFeePaise")` : Prisma.sql`d."consultationFeePaise"`;
    if (q.mode === "ONLINE") where.push(this.policy.onlineEnabled === false ? Prisma.sql`FALSE` : Prisma.sql`d."offersOnline" = true`);
    if (q.minFee !== undefined) where.push(Prisma.sql`${fee} >= ${q.minFee}`);
    if (q.maxFee !== undefined) where.push(Prisma.sql`${fee} <= ${q.maxFee}`);
    if (q.minExperience !== undefined) where.push(Prisma.sql`d."yearsExperience" >= ${q.minExperience}`);

    // Availability. Without a date, "has_schedule" is a ranking signal (the doctor publishes any active hours here).
    // With a date, the doctor must have at least one OPEN slot that day: generated from the active weekly rules in the
    // clinic's timezone, at least minLead from now, within the booking horizon, not overlapping leave, and not overlapping
    // a CONFIRMED or unexpired HELD reservation. This mirrors availability/slots.ts generateSlots(); a test compares both.
    const modeRule = q.mode ? Prisma.sql`AND ar."mode" = ${q.mode}::"ConsultationMode"` : this.policy.onlineEnabled === false ? Prisma.sql`AND ar."mode" = 'IN_PERSON'::"ConsultationMode"` : Prisma.empty;
    let hasSchedule = Prisma.sql`EXISTS (SELECT 1 FROM "AvailabilityRule" ar WHERE ar."doctorId" = d.id AND ar."clinicId" = c.id AND ar."active" ${modeRule})`;
    if (q.date) {
      const weekday = new Date(`${q.date}T00:00:00Z`).getUTCDay();
      hasSchedule = Prisma.sql`EXISTS (
        SELECT 1 FROM "AvailabilityRule" ar
        CROSS JOIN LATERAL generate_series(ar."startMinute", ar."endMinute" - ar."slotMinutes", ar."slotMinutes") AS g(minute)
        CROSS JOIN LATERAL (SELECT ((${q.date}::date)::timestamp + make_interval(mins => g.minute)) AT TIME ZONE c."timezone" AS s) st
        WHERE ar."doctorId" = d.id AND ar."clinicId" = c.id AND ar."active" AND ar."weekday" = ${weekday} ${modeRule}
          AND st.s >= now() + make_interval(mins => ${this.policy.minLeadMinutes}::int)
          AND st.s <= now() + make_interval(days => ${this.policy.horizonDays}::int)
          AND NOT EXISTS (SELECT 1 FROM "SlotReservation" sr WHERE sr."doctorId" = d.id
              AND (sr."status" = 'CONFIRMED' OR (sr."status" = 'HELD' AND (sr."holdExpiresAt" IS NULL OR sr."holdExpiresAt" > now())))
              AND sr."startsAt" < st.s + make_interval(mins => ar."slotMinutes") AND sr."endsAt" > st.s)
          AND NOT EXISTS (SELECT 1 FROM "AvailabilityException" ex WHERE ex."doctorId" = d.id
              AND ex."startsAt" < st.s + make_interval(mins => ar."slotMinutes") AND ex."endsAt" > st.s)
      )`;
      where.push(hasSchedule);
    }

    // Ranking: text relevance + schedule availability + proximity + verification (constant: every hit is verified).
    const score = Prisma.sql`(rel + (CASE WHEN has_schedule THEN 0.3 ELSE 0 END)
      + (CASE WHEN distance_m IS NULL THEN 0 ELSE 0.5 / (1 + distance_m / 5000.0) END) + 0.2)::float8`;
    const order = {
      relevance: Prisma.sql`score DESC, id`,
      distance: Prisma.sql`distance_m ASC NULLS LAST, id`,
      fee_asc: Prisma.sql`eff_fee ASC, id`,
      fee_desc: Prisma.sql`eff_fee DESC, id`,
      experience: Prisma.sql`years DESC, id`,
      rating: Prisma.sql`avg_rating DESC NULLS LAST, review_count DESC, id`,
    }[q.sort];

    const rows = await this.prisma.$queryRaw<(Row & { eff_fee: number })[]>(Prisma.sql`
      WITH base AS (
        SELECT d.id, d."displayName" AS name, d.bio, d."yearsExperience" AS years, d.languages,
               d."consultationFeePaise" AS fee, d."onlineFeePaise" AS online_fee, d."offersOnline" AS offers_online,
               d."bookingMode"::text AS booking_mode, (${fee})::int AS eff_fee,
               c.id AS clinic_id, c.name AS clinic_name, c.locality, c.city, c.pincode, c."addressLine" AS address,
               c.latitude, c.longitude, c."createdAt" AS c_created,
               ${dist} AS distance_m, ${relevance} AS rel, ${hasSchedule} AS has_schedule,
               rv.avg_rating, COALESCE(rv.review_count, 0) AS review_count
        FROM "Doctor" d
        JOIN "DoctorClinic" dc ON dc."doctorId" = d.id AND dc."active" = true
        JOIN "Clinic" c ON c.id = dc."clinicId"
        LEFT JOIN "Organization" o ON o.id = c."organizationId"
        LEFT JOIN LATERAL (
          SELECT AVG(r.rating)::float8 AS avg_rating, COUNT(*)::int AS review_count
          FROM "Review" r WHERE r."doctorId" = d.id AND r.status = 'PUBLISHED' AND r."deletedAt" IS NULL
        ) rv ON true
        WHERE ${Prisma.join(where, " AND ")}
      ), best AS (
        -- one row per doctor: the closest matching location
        SELECT DISTINCT ON (id) * FROM base ORDER BY id, distance_m ASC NULLS LAST, c_created
      ), scored AS (
        SELECT *, ${score} AS score, COUNT(*) OVER()::int AS total FROM best
      )
      SELECT * FROM scored ORDER BY ${order} LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);

    const hits: SearchHit[] = rows.map((r) => ({
      id: r.id, name: r.name, bio: r.bio, yearsExperience: r.years, languages: r.languages,
      consultationFeePaise: r.fee, onlineFeePaise: r.online_fee, offersOnline: r.offers_online && this.policy.onlineEnabled !== false, bookingMode: r.booking_mode,
      rating: r.review_count > 0 && r.avg_rating !== null ? { average: Math.round(r.avg_rating * 10) / 10, count: r.review_count } : null,
      clinic: { id: r.clinic_id, name: r.clinic_name, locality: r.locality, city: r.city, pincode: r.pincode, addressLine: r.address, latitude: r.latitude, longitude: r.longitude },
      distanceKm: r.distance_m === null ? null : Math.round(r.distance_m / 100) / 10,
      hasOpenSlotOnRequestedDate: q.date ? r.has_schedule : null,
    }));
    return { hits, total: rows[0]?.total ?? 0 };
  }
}

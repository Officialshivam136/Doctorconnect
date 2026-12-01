import { Prisma, type PrismaClient } from "@prisma/client";
import { notFound } from "../../platform/errors.js";
import type { DoctorSearchEngine } from "./search.engine.js";
import { VISIBLE } from "./search.postgres.js";
import type { SearchQuery } from "./search.validators.js";

const CITY_ROW = Prisma.sql`
  FROM "Doctor" d
  JOIN "DoctorClinic" dc ON dc."doctorId" = d.id AND dc."active" = true
  JOIN "Clinic" c ON c.id = dc."clinicId"
  LEFT JOIN "Organization" o ON o.id = c."organizationId"
  WHERE ${VISIBLE}`;

/** Read-only public discovery. Nothing here ever returns contact details, user ids, or storage keys. */
export class SearchService {
  constructor(private prisma: PrismaClient, private engine: DoctorSearchEngine, private onlineEnabled = true) {}

  async searchDoctors(q: SearchQuery) {
    const names = await this.engine.search(q);
    const specs = await this.specializationsFor(names.hits.map((h) => h.id));
    return {
      total: names.total,
      hits: names.hits.map((h) => ({
        ...h,
        verified: true, // the engine only returns admin-verified providers
        sponsored: false, // no sponsored placements exist yet; when they do they MUST set this true and be labelled in the UI
        specializations: specs.get(h.id) ?? [],
      })),
    };
  }

  private async specializationsFor(doctorIds: string[]) {
    const rows = await this.prisma.doctorSpecialization.findMany({
      where: { doctorId: { in: doctorIds } },
      include: { specialization: true },
      orderBy: { isPrimary: "desc" },
    });
    const map = new Map<string, { slug: string; name: string; nameHi: string | null }[]>();
    for (const r of rows) {
      const list = map.get(r.doctorId) ?? [];
      list.push({ slug: r.specialization.slug, name: r.specialization.nameEn, nameHi: r.specialization.nameHi });
      map.set(r.doctorId, list);
    }
    return map;
  }

  /** A clinic is public iff it is not deleted and is independent or belongs to a VERIFIED organization. */
  private isPublicClinic(c: { deletedAt: Date | null; organization: { verificationStatus: string; deletedAt: Date | null } | null }) {
    return !c.deletedAt && (c.organization === null || (c.organization.verificationStatus === "VERIFIED" && !c.organization.deletedAt));
  }

  async doctorProfile(id: string) {
    const d = await this.prisma.doctor.findFirst({
      where: { id, deletedAt: null, publiclyBookable: true, verificationStatus: "VERIFIED" },
      include: {
        specializations: { include: { specialization: true }, orderBy: { isPrimary: "desc" } },
        clinics: { where: { active: true }, include: { clinic: { include: { organization: true } } } },
      },
    });
    if (!d) throw notFound("Doctor not found"); // unverified/suspended/unknown are indistinguishable
    const clinics = d.clinics.filter((l) => this.isPublicClinic(l.clinic));
    if (clinics.length === 0) throw notFound("Doctor not found");

    const where = { doctorId: id, status: "PUBLISHED" as const, deletedAt: null };
    const [agg, reviews] = await Promise.all([
      this.prisma.review.aggregate({ where, _avg: { rating: true }, _count: true }),
      this.prisma.review.findMany({ where, orderBy: { createdAt: "desc" }, take: 10, select: { rating: true, comment: true, createdAt: true } }), // no patient identity
    ]);
    return {
      id: d.id, name: d.displayName, bio: d.bio, yearsExperience: d.yearsExperience, languages: d.languages,
      consultationFeePaise: d.consultationFeePaise, onlineFeePaise: this.onlineEnabled ? d.onlineFeePaise : null, offersOnline: d.offersOnline && this.onlineEnabled, payAtClinicEnabled: d.payAtClinicEnabled, bookingMode: d.bookingMode,
      verified: true, sponsored: false,
      specializations: d.specializations.map((s) => ({ slug: s.specialization.slug, name: s.specialization.nameEn, nameHi: s.specialization.nameHi })),
      clinics: clinics.map(({ clinic: c }) => this.clinicDto(c)),
      rating: agg._count > 0 && agg._avg.rating !== null ? { average: Math.round(agg._avg.rating * 10) / 10, count: agg._count } : null,
      reviews,
    };
  }

  private clinicDto(c: { id: string; name: string; addressLine: string; locality: string; city: string; state: string; pincode: string; latitude: number | null; longitude: number | null; timezone: string; organization: { name: string; type: string } | null }) {
    return {
      id: c.id, name: c.name, addressLine: c.addressLine, locality: c.locality, city: c.city, state: c.state, pincode: c.pincode,
      latitude: c.latitude, longitude: c.longitude, timezone: c.timezone,
      organization: c.organization ? { name: c.organization.name, type: c.organization.type } : null,
    };
  }

  async clinicProfile(id: string) {
    const c = await this.prisma.clinic.findFirst({ where: { id, deletedAt: null }, include: { organization: true } });
    if (!c || !this.isPublicClinic(c)) throw notFound("Clinic not found");
    const links = await this.prisma.doctorClinic.findMany({
      where: { clinicId: id, active: true, doctor: { deletedAt: null, publiclyBookable: true, verificationStatus: "VERIFIED" } },
      include: { doctor: { include: { specializations: { include: { specialization: true }, orderBy: { isPrimary: "desc" } } } } },
    });
    // An independent clinic with no bookable doctor is not a public page.
    if (links.length === 0) throw notFound("Clinic not found");
    return {
      ...this.clinicDto(c),
      doctors: links.map(({ doctor: d }) => ({
        id: d.id, name: d.displayName, yearsExperience: d.yearsExperience, consultationFeePaise: d.consultationFeePaise,
        offersOnline: d.offersOnline, specializations: d.specializations.map((s) => ({ slug: s.specialization.slug, name: s.specialization.nameEn })),
      })),
    };
  }

  async cities() {
    const rows = await this.prisma.$queryRaw<{ city: string; doctors: number }[]>(Prisma.sql`
      SELECT c."city" AS city, COUNT(DISTINCT d.id)::int AS doctors ${CITY_ROW} GROUP BY c."city" ORDER BY doctors DESC, city ASC LIMIT 200`);
    return rows;
  }

  async localities(city: string) {
    return this.prisma.$queryRaw<{ locality: string; doctors: number }[]>(Prisma.sql`
      SELECT c."locality" AS locality, COUNT(DISTINCT d.id)::int AS doctors ${CITY_ROW} AND lower(c."city") = lower(${city})
      GROUP BY c."locality" ORDER BY doctors DESC, locality ASC LIMIT 500`);
  }
}

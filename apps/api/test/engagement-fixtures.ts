import type { Role } from "@prisma/client";
import { insertAppt, makeDoctor, makePatient, mint, type H } from "./engine-fixtures.js";
import { seedUser } from "./helpers.js";

export type Doc = Awaited<ReturnType<typeof makeDoctor>>;
export type Pat = Awaited<ReturnType<typeof makePatient>>;

/** A visit that already happened (default: two days ago, 15 minutes long), inserted directly. */
export function visit(h: H, d: Doc, p: Pat, over: { daysAgo?: number; status?: "COMPLETED" | "IN_PROGRESS" | "CONFIRMED" | "NO_SHOW"; dependentId?: string } = {}) {
  return insertAppt(h, {
    doctorId: d.doctor.id, clinicId: d.clinic.id, patientId: p.patient.id, startsAt: new Date(Date.now() - (over.daysAgo ?? 2) * 86_400_000),
    status: over.status ?? "COMPLETED", dependentId: over.dependentId,
  });
}

/** A signed-in operator (MFA-verified session) of the given role. */
export async function makeOperator(h: H, role: Extract<Role, "PLATFORM_ADMIN" | "SUPPORT_AGENT">) {
  const { user } = await seedUser(h.prisma, role);
  return { user, bearer: await mint(h, user.id, role) };
}

export const auth = (bearer: string) => ({ Authorization: bearer });

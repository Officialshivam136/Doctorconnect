// The "How it works" guide: for each kind of user, the problem each screen solves and where to see it. The wording lives in
// the message catalogs (tour.<role>.<n>.title / .problem / .solution), so it is available in English and Hindi.
export type TourRole = "patient" | "doctor" | "clinic" | "support" | "admin";

export const TOUR: { role: TourRole; demoRole: string; steps: { href: string; public?: boolean }[] }[] = [
  { role: "patient", demoRole: "PATIENT", steps: [{ href: "/doctors", public: true }, { href: "/specializations", public: true }, { href: "/appointments" }, { href: "/prescriptions" }, { href: "/notifications" }, { href: "/support" }] },
  { role: "doctor", demoRole: "DOCTOR", steps: [{ href: "/doctor" }, { href: "/doctor/schedule" }, { href: "/doctor" }, { href: "/doctor/reviews" }, { href: "/doctor/earnings" }] },
  { role: "clinic", demoRole: "CLINIC_ADMIN", steps: [{ href: "/org" }, { href: "/org" }, { href: "/org" }] },
  { role: "support", demoRole: "SUPPORT_AGENT", steps: [{ href: "/admin/support" }, { href: "/admin/users" }] },
  { role: "admin", demoRole: "PLATFORM_ADMIN", steps: [{ href: "/admin" }, { href: "/admin/verifications" }, { href: "/admin/reviews" }, { href: "/admin/refunds" }, { href: "/admin/audit" }] },
];

/** The role and step a link such as /tour?role=doctor&step=2 asks for; anything unknown falls back to the beginning. */
export function parseTour(role: string | null, step: string | null) {
  const r = TOUR.find((x) => x.role === role) ?? TOUR[0]!;
  const n = Number(step);
  const index = Number.isInteger(n) && n >= 1 && n <= r.steps.length ? n - 1 : 0;
  return { tour: r, index };
}

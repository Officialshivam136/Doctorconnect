import type { AppointmentStatus } from "@prisma/client";
import { AppError } from "../../platform/errors.js";

/**
 * The complete appointment lifecycle. This table is the ONLY definition of legal moves, and
 * AppointmentsService.transition() is the ONLY code that writes Appointment.status, so no code path can skip it.
 *
 *   PENDING_PAYMENT ──paid──▶ CONFIRMED            (instant booking)
 *                   ──paid──▶ PENDING_APPROVAL     (request booking)
 *                   ──hold lapses──▶ EXPIRED ──late payment, slot still free──▶ CONFIRMED / PENDING_APPROVAL
 *   PENDING_APPROVAL ──approve──▶ CONFIRMED  ──reject──▶ REJECTED  ──window lapses──▶ EXPIRED
 *   CONFIRMED ──check-in──▶ CHECKED_IN ──start──▶ IN_PROGRESS ──complete──▶ COMPLETED
 *   CONFIRMED ──patient reschedule of a request-mode doctor──▶ PENDING_APPROVAL
 *   CONFIRMED ──after start time──▶ NO_SHOW
 *   PENDING_PAYMENT / PENDING_APPROVAL / CONFIRMED ──cancel──▶ CANCELLED
 *   Terminal: COMPLETED, REJECTED, CANCELLED, NO_SHOW (EXPIRED is terminal except for the late-payment revival).
 */
export const TRANSITIONS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  PENDING_PAYMENT: ["CONFIRMED", "PENDING_APPROVAL", "EXPIRED", "CANCELLED"],
  PENDING_APPROVAL: ["CONFIRMED", "REJECTED", "EXPIRED", "CANCELLED"],
  CONFIRMED: ["CHECKED_IN", "PENDING_APPROVAL", "NO_SHOW", "CANCELLED"],
  CHECKED_IN: ["IN_PROGRESS"],
  IN_PROGRESS: ["COMPLETED"],
  EXPIRED: ["CONFIRMED", "PENDING_APPROVAL"],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
  NO_SHOW: [],
};

/** Statuses that occupy a slot and count as "active" for guards. */
export const ACTIVE_STATUSES: AppointmentStatus[] = ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS"];
export const CANCELLABLE: AppointmentStatus[] = ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED"];
export const RESCHEDULABLE: AppointmentStatus[] = ["PENDING_APPROVAL", "CONFIRMED"];

export function assertTransition(from: AppointmentStatus, to: AppointmentStatus) {
  if (!TRANSITIONS[from].includes(to)) {
    throw new AppError("INVALID_TRANSITION", 409, `An appointment that is ${from} cannot become ${to}`);
  }
}

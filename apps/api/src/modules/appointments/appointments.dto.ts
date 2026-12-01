import type { Appt } from "./appointments.repository.js";
import { CANCELLABLE, RESCHEDULABLE } from "./state-machine.js";

export type Viewer = "PATIENT" | "DOCTOR" | "STAFF";
type Policy = { CANCEL_FREE_HOURS: number; MAX_RESCHEDULES: number };

/**
 * Role-scoped view of an appointment: the minimum each party needs.
 *  - PATIENT: everything about their own booking.
 *  - DOCTOR: who is coming and why (the reason is clinical context), but no contact details.
 *  - STAFF (receptionist/org admin): who and when, to run the front desk; never the reason.
 */
export function toDto(a: Appt, viewer: Viewer, policy: Policy, now = new Date()) {
  const person = a.dependent ? { name: a.dependent.fullName, relationship: a.dependent.relationship, bookedBy: a.patient.user.fullName } : { name: a.patient.user.fullName, relationship: "self" as const };
  const started = a.startsAt <= now;
  const freeUntil = new Date(a.startsAt.getTime() - policy.CANCEL_FREE_HOURS * 3_600_000);
  const proposal = a.rescheduleProposals[0] ?? null;
  const pending = a.status === "PENDING_PAYMENT" || a.status === "PENDING_APPROVAL";

  return {
    id: a.id,
    status: a.status,
    mode: a.mode,
    paymentMode: a.paymentMode,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    feePaise: a.feePaise,
    doctor: { id: a.doctor.id, name: a.doctor.displayName },
    clinic: { id: a.clinic.id, name: a.clinic.name, addressLine: a.clinic.addressLine, locality: a.clinic.locality, city: a.clinic.city, timezone: a.clinic.timezone },
    ...(viewer !== "PATIENT" && { patient: person }),
    // The booking patient already knows who it is for, unless it is a family member: then say who (the account holder has several).
    ...(viewer === "PATIENT" && { bookedFor: a.dependent ? { id: a.dependent.id, name: a.dependent.fullName, relationship: a.dependent.relationship } : null }),
    ...(viewer !== "STAFF" && a.reason && { reason: a.reason }),
    ...(pending && a.reservation.holdExpiresAt && viewer !== "DOCTOR" && { holdExpiresAt: a.reservation.holdExpiresAt }),
    ...(a.status === "CANCELLED" && { cancelledBy: a.cancelledBy, cancelledReason: a.cancelledReason, cancelledLate: a.cancelledLate }),
    ...(a.status === "REJECTED" && { rejectedReason: a.cancelledReason }),
    ...(proposal && { proposal: { id: proposal.id, startsAt: proposal.startsAt, endsAt: proposal.endsAt, note: proposal.note, expiresAt: proposal.expiresAt } }),
    rescheduleCount: a.rescheduleCount,
    viewerRole: viewer,
    freeCancellationUntil: freeUntil,
    // What this viewer may do right now. Convenience for UIs only: the server re-checks every action.
    actions: {
      cancel: CANCELLABLE.includes(a.status) && !started,
      reschedule: RESCHEDULABLE.includes(a.status) && !started && (viewer !== "PATIENT" || (a.rescheduleCount < policy.MAX_RESCHEDULES && now <= freeUntil)),
      approve: viewer !== "PATIENT" && a.status === "PENDING_APPROVAL",
      reject: viewer !== "PATIENT" && a.status === "PENDING_APPROVAL",
      checkIn: viewer !== "PATIENT" && a.status === "CONFIRMED",
      start: viewer === "DOCTOR" && a.status === "CHECKED_IN",
      complete: viewer === "DOCTOR" && a.status === "IN_PROGRESS",
      noShow: viewer !== "PATIENT" && a.status === "CONFIRMED" && started,
      // A provider may propose a new time (the patient decides); the patient answers; the provider may take the proposal back.
      proposeReschedule: viewer !== "PATIENT" && a.status === "CONFIRMED" && !proposal && a.startsAt.getTime() - now.getTime() > 60 * 60_000,
      answerProposal: viewer === "PATIENT" && !!proposal && a.status === "CONFIRMED" && !started,
      withdrawProposal: viewer !== "PATIENT" && !!proposal,
    },
  };
}
export type AppointmentDto = ReturnType<typeof toDto>;

import type { AppointmentStatus } from "@prisma/client";

export type RefundPolicyConfig = { LATE_CANCEL_REFUND_PERCENT: number; NO_SHOW_REFUND_PERCENT: number };
export type RefundFacts = { status: AppointmentStatus; cancelledBy: string | null; cancelledLate: boolean };

/**
 * How much of an online payment the patient is owed back, in integer paise. Pure: no clock, no database.
 *
 *  - The provider (or the system) cancels, rejects or lets a booking lapse  -> 100%
 *  - The patient cancels in time, or withdraws a request nobody accepted      -> 100%
 *  - The patient cancels a CONFIRMED visit inside the free window ("late")    -> LATE_CANCEL_REFUND_PERCENT
 *  - The patient does not show up                                             -> NO_SHOW_REFUND_PERCENT
 *  - Any other state (the visit is happening or happened)                     -> 0
 *
 * Percentages round DOWN to a whole paisa so the platform never refunds more than the policy says.
 * A payment that arrives for a booking that no longer exists is refunded in full by the caller (reason DUPLICATE or
 * SLOT_LOST), not through this function.
 */
export function refundTargetPaise(paidPaise: number, f: RefundFacts, cfg: RefundPolicyConfig): number {
  const pct = (p: number) => Math.floor((paidPaise * Math.min(100, Math.max(0, p))) / 100);
  switch (f.status) {
    case "CANCELLED":
      return f.cancelledBy === "PATIENT" && f.cancelledLate ? pct(cfg.LATE_CANCEL_REFUND_PERCENT) : paidPaise;
    case "REJECTED":
    case "EXPIRED":
      return paidPaise;
    case "NO_SHOW":
      return pct(cfg.NO_SHOW_REFUND_PERCENT);
    default:
      return 0;
  }
}

/** The statuses from which a refund may be owed. */
export const REFUNDABLE_STATUSES: AppointmentStatus[] = ["CANCELLED", "REJECTED", "EXPIRED", "NO_SHOW"];

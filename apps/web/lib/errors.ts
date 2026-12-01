import { ApiRequestError } from "@/lib/api";
import type { MessageKey } from "@/messages/en";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

const BY_CODE: Record<string, MessageKey> = {
  SLOT_UNAVAILABLE: "err.slotUnavailable",
  SLOT_NOT_OFFERED: "err.slotNotOffered",
  TOO_MANY_HOLDS: "err.tooManyHolds",
  TOO_MANY_REQUESTS: "err.tooManyRequests",
  ALREADY_BOOKED_AT_THAT_TIME: "err.alreadyBooked",
  HOLD_EXPIRED: "err.holdExpired",
  NOT_PAYABLE: "err.notPayable",
  PAYMENT_GATEWAY_UNAVAILABLE: "err.gatewayDown",
  INVALID_SIGNATURE: "err.paymentVerify",
  PAYMENT_MISMATCH: "err.paymentVerify",
  RATE_LIMITED: "err.rateLimited",
  NETWORK: "err.network",
  TOO_LATE: "err.tooLate",
  TOO_LATE_TO_RESCHEDULE: "err.tooLateToReschedule",
  RESCHEDULE_LIMIT: "err.rescheduleLimit",
  STATE_CHANGED: "err.stateChanged",
  HAS_UPCOMING_APPOINTMENTS: "err.hasUpcoming",
  TOO_MANY_DEPENDENTS: "err.tooManyDependents",
  MFA_REQUIRED: "err.mfaRequired",
  TOO_MANY_OPEN: "err.tooManyOpen",
  INVALID_OTP: "err.otpInvalid",
  OTP_ATTEMPTS_EXCEEDED: "err.otpAttempts",
  CLOSED: "err.closed",
};

/** A message safe to show a person: translated for known codes, the server's own sentence otherwise (never a stack or internals). */
export function friendlyError(e: unknown, t: T): string {
  if (e instanceof ApiRequestError) {
    const key = BY_CODE[e.code];
    if (key) return t(key);
    if (e.status >= 500) return t("err.server");
    if (Array.isArray(e.error.details) && e.error.details.length) return e.error.details.map((d) => d.message).join(" ");
    return e.error.message;
  }
  return t("err.generic");
}

export const isMfaRequired = (e: unknown) => e instanceof ApiRequestError && e.code === "MFA_REQUIRED";

/**
 * Where to send a privileged account that has not finished two-step set-up, or null to do nothing. A background query
 * (`meta: { quiet: true }`, such as the notification count in the header) must never trigger it: the redirect is a full
 * page load, and firing it from the sign-in page would throw away the session state the set-up page depends on.
 */
export function mfaRedirect(e: unknown, pathname: string, quiet?: boolean): string | null {
  if (quiet || !isMfaRequired(e) || pathname.startsWith("/account/security")) return null;
  return `/account/security?next=${encodeURIComponent(pathname)}`;
}
export const isNotFound = (e: unknown) => e instanceof ApiRequestError && e.status === 404;

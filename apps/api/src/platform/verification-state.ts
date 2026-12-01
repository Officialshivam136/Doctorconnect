import type { VerificationStatus } from "@prisma/client";
import { AppError } from "./errors.js";

/** Review actions an admin can take, and the only transitions each allows. */
export const REVIEW_ACTIONS = ["start", "approve", "reject", "suspend", "reinstate"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const ACTION_TRANSITIONS: Record<ReviewAction, { from: VerificationStatus[]; to: VerificationStatus }> = {
  start: { from: ["SUBMITTED"], to: "UNDER_REVIEW" },
  approve: { from: ["UNDER_REVIEW"], to: "VERIFIED" }, // must be reviewed first: no SUBMITTED → VERIFIED shortcut
  reject: { from: ["SUBMITTED", "UNDER_REVIEW"], to: "REJECTED" },
  suspend: { from: ["VERIFIED"], to: "SUSPENDED" },
  reinstate: { from: ["SUSPENDED"], to: "VERIFIED" },
};

/** Provider-initiated: DRAFT or REJECTED → SUBMITTED. Nothing else is self-service. */
export const SUBMITTABLE: VerificationStatus[] = ["DRAFT", "REJECTED"];

export function targetFor(action: ReviewAction, from: VerificationStatus): VerificationStatus {
  const t = ACTION_TRANSITIONS[action];
  if (!t.from.includes(from)) {
    throw new AppError("INVALID_TRANSITION", 409, `Cannot ${action} a provider whose status is ${from}`);
  }
  return t.to;
}

export function assertSubmittable(from: VerificationStatus) {
  if (!SUBMITTABLE.includes(from)) {
    throw new AppError("INVALID_TRANSITION", 409, `Cannot submit while status is ${from}`);
  }
}

import { z } from "zod";
import { REVIEW_ACTIONS } from "../../platform/verification-state.js";

export const queueQuerySchema = z.object({
  type: z.enum(["doctor", "organization"]),
  status: z.enum(["SUBMITTED", "UNDER_REVIEW", "VERIFIED", "REJECTED", "SUSPENDED"]).optional(),
});

/**
 * Sensitive operations require explicit confirmation; rejecting or suspending also requires a recorded reason.
 */
export const reviewSchema = z
  .object({
    action: z.enum(REVIEW_ACTIONS),
    notes: z.string().trim().max(1000).optional(),
    confirm: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.action !== "start" && v.confirm !== true) {
      ctx.addIssue({ code: "custom", path: ["confirm"], message: `confirm must be true to ${v.action}` });
    }
    if (v.action === "approve" && (v.notes?.length ?? 0) < 20) {
      ctx.addIssue({ code: "custom", path: ["notes"], message: "Record what was verified (e.g. register and registration number checked) in at least 20 characters" });
    }
    if ((v.action === "reject" || v.action === "suspend") && (v.notes?.length ?? 0) < 5) {
      ctx.addIssue({ code: "custom", path: ["notes"], message: `A reason is required to ${v.action}` });
    }
  });

import { z } from "zod";

export const CATEGORIES = ["APPOINTMENT", "PAYMENT", "DOCTOR", "TECHNICAL", "ACCOUNT", "OTHER"] as const;
export const STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;

export const createComplaintSchema = z.object({
  category: z.enum(CATEGORIES),
  subject: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(2000),
  appointmentId: z.uuid().optional(),
}).strict();
export const replySchema = z.object({ body: z.string().trim().min(1).max(2000) }).strict();

export const staffReplySchema = z.object({ body: z.string().trim().min(1).max(2000), internal: z.boolean().default(false) }).strict();
export const staffUpdateSchema = z.object({ status: z.enum(STATUSES).optional(), assignToMe: z.boolean().optional() }).strict()
  .refine((v) => v.status !== undefined || v.assignToMe !== undefined, "Nothing to update");

const page = {
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
};
export const mineQuerySchema = z.object({ ...page });
export const staffQuerySchema = z.object({
  status: z.enum(STATUSES).optional(),
  assigned: z.enum(["me", "unassigned"]).optional(),
  ticket: z.coerce.number().int().min(1).max(2_000_000_000).optional(),
  ...page,
});

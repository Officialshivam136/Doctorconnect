import { z } from "zod";

const rating = z.number().int().min(1).max(5);
const comment = z.string().trim().max(500);

export const createReviewSchema = z.object({ rating, comment: comment.optional() }).strict();
export const patchReviewSchema = z.object({ rating: rating.optional(), comment: comment.nullable().optional() }).strict()
  .refine((v) => v.rating !== undefined || v.comment !== undefined, "Nothing to update");
export const reportReviewSchema = z.object({ reason: z.string().trim().min(5).max(300) }).strict();
export const hideReviewSchema = z.object({ reason: z.string().trim().min(5).max(300) }).strict();

export const mineQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});
export const adminReviewsQuerySchema = z.object({
  status: z.enum(["PUBLISHED", "HIDDEN"]).optional(),
  reported: z.enum(["true"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

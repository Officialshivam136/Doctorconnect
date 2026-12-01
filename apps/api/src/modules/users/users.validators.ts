import { z } from "zod";

export const updateMeSchema = z
  .object({ fullName: z.string().trim().min(2).max(100), locale: z.enum(["en", "hi"]) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const RELATIONSHIPS = ["SPOUSE", "CHILD", "PARENT", "SIBLING", "OTHER"] as const;
const dob = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s && new Date(`${s}T00:00:00Z`) <= new Date() && s >= "1900-01-01", "Invalid date of birth");
export const dependentSchema = z
  .object({
    fullName: z.string().trim().min(2).max(100),
    relationship: z.enum(RELATIONSHIPS),
    dob: dob.optional(),
    gender: z.enum(["FEMALE", "MALE", "OTHER"]).optional(),
  })
  .strict();
export const dependentPatchSchema = dependentSchema.partial().refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type DependentInput = z.infer<typeof dependentSchema>;

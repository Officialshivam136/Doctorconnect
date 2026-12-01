import { z } from "zod";

const text = (max: number) => z.string().trim().max(max);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Invalid date");

export const medicineSchema = z.object({
  name: text(120).min(1),
  dosage: text(60).optional(),
  frequency: text(60).optional(),
  duration: text(60).optional(),
  instructions: text(200).optional(),
}).strict();

/** What the doctor writes after a visit. Everything except privateNotes is shown to the patient once issued. */
export const prescriptionSchema = z.object({
  diagnosis: text(500).optional(),
  advice: text(2000).optional(),
  medicines: z.array(medicineSchema).max(20).default([]),
  followUpOn: date.optional(),
  privateNotes: text(4000).optional(),
}).strict();
export type PrescriptionInput = z.infer<typeof prescriptionSchema>;
export type Medicine = z.infer<typeof medicineSchema>;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});

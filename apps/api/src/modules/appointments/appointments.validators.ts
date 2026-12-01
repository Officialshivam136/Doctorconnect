import { z } from "zod";

export const bookSchema = z.object({
  doctorId: z.uuid(),
  clinicId: z.uuid(),
  startsAt: z.coerce.date(),
  mode: z.enum(["IN_PERSON", "ONLINE"]),
  paymentMode: z.enum(["ONLINE", "PAY_AT_CLINIC"]),
  dependentId: z.uuid().optional(),
  reason: z.string().trim().max(500).optional(), // sensitive: only the patient and the treating doctor ever see it
});
export type BookInput = z.infer<typeof bookSchema>;

export const cancelSchema = z.object({ reason: z.string().trim().max(300).optional() });
export const rejectSchema = z.object({ reason: z.string().trim().min(5).max(300) });
/** A provider asks the patient to move to another time at the same place. The patient decides. */
export const proposeSchema = z.object({ startsAt: z.coerce.date(), note: z.string().trim().max(200).optional() });
export const rescheduleSchema = z.object({ startsAt: z.coerce.date(), clinicId: z.uuid().optional() });

const csv = (values: readonly string[]) =>
  z.string().transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)).pipe(z.array(z.enum(values as [string, ...string[]])).max(10));
const STATUSES = ["PENDING_PAYMENT", "PENDING_APPROVAL", "CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "REJECTED", "CANCELLED", "EXPIRED", "NO_SHOW"] as const;

export const listQuerySchema = z.object({
  status: csv(STATUSES).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  organizationId: z.uuid().optional(), // staff must say which organization they are acting for
  clinicId: z.uuid().optional(),
  doctorId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** Idempotency-Key: client-generated, opaque, 8-100 safe characters (a UUID is ideal). */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_\-:.]{8,100}$/, "Idempotency-Key must be 8-100 characters: letters, digits, _ - : .");

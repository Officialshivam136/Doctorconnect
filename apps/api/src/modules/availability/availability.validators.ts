import { z } from "zod";

const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
export const toMinutes = (t: string) => (t === "24:00" ? 1440 : Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)));

export const ruleInputSchema = z.object({
  clinicId: z.uuid(),
  weekday: z.number().int().min(0).max(6), // 0 = Sunday; evaluated in the clinic's timezone
  startTime: z.string().regex(hhmm, "Use HH:MM (24-hour)"),
  endTime: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "Use HH:MM (24-hour)"),
  slotMinutes: z.number().int().min(5).max(120).default(15),
  mode: z.enum(["IN_PERSON", "ONLINE"]).default("IN_PERSON"),
}).refine((v) => toMinutes(v.endTime) - toMinutes(v.startTime) >= v.slotMinutes, { message: "The window must fit at least one slot", path: ["endTime"] });

export const rulePatchSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  startTime: z.string().regex(hhmm),
  endTime: z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/),
  slotMinutes: z.number().int().min(5).max(120),
  mode: z.enum(["IN_PERSON", "ONLINE"]),
  active: z.boolean(),
}).partial().refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const exceptionInputSchema = z.object({
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  reason: z.string().trim().max(200).optional(),
  /** If true, existing active appointments inside the leave are cancelled (free, provider-initiated). Otherwise a conflict is returned. */
  cancelConflicting: z.boolean().default(false),
}).refine((v) => v.endsAt > v.startsAt, { message: "endsAt must be after startsAt", path: ["endsAt"] })
  .refine((v) => v.endsAt.getTime() - v.startsAt.getTime() <= 90 * 86_400_000, { message: "A leave block cannot exceed 90 days", path: ["endsAt"] })
  .refine((v) => v.endsAt > new Date(), { message: "Leave must end in the future", path: ["endsAt"] });

export const slotsQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Invalid date"),
  days: z.coerce.number().int().min(1).max(14).default(1),
  clinicId: z.uuid().optional(),
  mode: z.enum(["IN_PERSON", "ONLINE"]).optional(),
});

export type RuleInput = z.infer<typeof ruleInputSchema>;
export type ExceptionInput = z.infer<typeof exceptionInputSchema>;

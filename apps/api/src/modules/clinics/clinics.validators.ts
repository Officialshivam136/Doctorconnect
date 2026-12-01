import { z } from "zod";

export const clinicInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  addressLine: z.string().trim().min(3).max(200),
  locality: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  pincode: z.string().regex(/^\d{6}$/, "PIN code must be 6 digits"),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  phone: z.string().trim().max(20).optional(),
  timezone: z.string().default("Asia/Kolkata").refine((tz) => {
    try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
  }, "Unknown timezone"),
});
export const clinicPatchSchema = clinicInputSchema.partial().refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type ClinicInput = z.infer<typeof clinicInputSchema>;

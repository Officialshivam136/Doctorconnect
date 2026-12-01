import { z } from "zod";

export const createOrgSchema = z.object({ name: z.string().trim().min(2).max(120) });
export const patchOrgSchema = createOrgSchema;

export const createInviteSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  role: z.enum(["RECEPTIONIST", "DOCTOR", "ADMIN"]),
  clinicId: z.uuid().optional(),
});
export const acceptInviteSchema = z.object({ token: z.string().min(20).max(200) });
export const acceptNewInviteSchema = acceptInviteSchema.extend({
  fullName: z.string().trim().min(2).max(100),
  password: z.string().min(10).max(128),
});

import { z } from "zod";
import { SELF_REGISTERABLE_ROLES } from "../../platform/rbac.js";

const phone = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ""))
  .transform((s) => (s.startsWith("+91") ? s.slice(3) : s.startsWith("91") && s.length === 12 ? s.slice(2) : s))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number"))
  .transform((s) => `+91${s}`);

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(10, "Password must be at least 10 characters").max(128);
const code = z.string().regex(/^\d{6}$/, "Code must be 6 digits");

export const targetSchema = z.union([
  z.object({ phone }).transform((v) => ({ channel: "SMS" as const, target: v.phone })),
  z.object({ email }).transform((v) => ({ channel: "EMAIL" as const, target: v.email })),
]);

export const otpRequestSchema = targetSchema;
export const otpVerifySchema = z
  .object({ code, fullName: z.string().trim().min(2).max(100).optional() })
  .and(targetSchema);

export const registerSchema = z.object({
  email,
  password,
  fullName: z.string().trim().min(2).max(100),
  role: z.enum(SELF_REGISTERABLE_ROLES).default("PATIENT"),
});
export const registerVerifySchema = z.object({ email, code });
export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({ email, code, newPassword: password });
export const mfaConfirmSchema = z.object({ code });
const recoveryCode = z.string().regex(/^[0-9a-f]{5}-[0-9a-f]{5}$/i, "Invalid recovery code");
export const mfaVerifySchema = z.object({ mfaToken: z.string().min(10), code: z.union([code, recoveryCode]) });

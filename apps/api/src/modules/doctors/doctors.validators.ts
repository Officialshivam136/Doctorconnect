import { z } from "zod";
import { ALLOWED_DOC_TYPES } from "../../adapters/storage.js";

const profileBase = z.object({
  displayName: z.string().trim().min(3).max(100),
  bio: z.string().trim().max(2000).optional(),
  yearsExperience: z.number().int().min(0).max(70),
  languages: z.array(z.enum(["en", "hi", "pa", "ur", "bn", "ta", "te", "mr", "gu", "kn", "ml"])).min(1).max(6),
  consultationFeePaise: z.number().int().min(0).max(10_000_000),
  onlineFeePaise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  offersOnline: z.boolean().default(false),
  payAtClinicEnabled: z.boolean().default(true),
  bookingMode: z.enum(["INSTANT", "REQUEST"]).default("REQUEST"),
  specializationSlugs: z.array(z.string().min(2).max(60)).min(1).max(5),
});

export const createProfileSchema = profileBase.refine((v) => !v.offersOnline || v.onlineFeePaise != null, {
  message: "onlineFeePaise is required when offersOnline is true",
  path: ["onlineFeePaise"],
});
export const patchProfileSchema = profileBase.partial().extend({ confirmReverification: z.boolean().optional() }).refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const uploadUrlSchema = z.object({
  filename: z.string().trim().min(1).max(120),
  contentType: z.enum(ALLOWED_DOC_TYPES),
});

export const CREDENTIAL_TYPES = ["MEDICAL_REGISTRATION", "DEGREE", "IDENTITY_PROOF", "OTHER"] as const;
export const credentialSchema = z
  .object({
    type: z.enum(CREDENTIAL_TYPES),
    registrationNo: z.string().trim().min(3).max(60).optional(),
    issuingBody: z.string().trim().min(2).max(120).optional(),
    documentKey: z.string().min(10).max(300),
  })
  .refine((v) => v.type !== "MEDICAL_REGISTRATION" || (v.registrationNo && v.issuingBody), {
    message: "registrationNo and issuingBody are required for a medical registration",
    path: ["registrationNo"],
  });

export type ProfileInput = z.infer<typeof createProfileSchema>;

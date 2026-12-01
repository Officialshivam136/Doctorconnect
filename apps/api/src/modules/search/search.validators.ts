import { z } from "zod";

const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Invalid date")
  .refine((s) => s >= todayIst(), "Date cannot be in the past")
  .refine((s) => Date.parse(`${s}T00:00:00Z`) - Date.parse(`${todayIst()}T00:00:00Z`) <= 90 * 86_400_000, "Date is too far ahead");

const num = (min: number, max: number) => z.coerce.number().min(min).max(max);

export const SORTS = ["relevance", "distance", "fee_asc", "fee_desc", "experience", "rating"] as const;

export const searchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    specialization: z.string().trim().min(2).max(60).optional(),
    city: z.string().trim().min(2).max(80).optional(),
    locality: z.string().trim().min(2).max(80).optional(),
    pincode: z.string().regex(/^\d{6}$/).optional(),
    lat: num(-90, 90).optional(),
    lng: num(-180, 180).optional(),
    radiusKm: num(0.1, 50).optional(),
    mode: z.enum(["IN_PERSON", "ONLINE"]).optional(),
    date: isoDate.optional(),
    minFee: z.coerce.number().int().min(0).optional(), // paise
    maxFee: z.coerce.number().int().min(0).optional(),
    minExperience: z.coerce.number().int().min(0).max(70).optional(),
    sort: z.enum(SORTS).default("relevance"),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .superRefine((v, ctx) => {
    const hasPoint = v.lat !== undefined && v.lng !== undefined;
    if ((v.lat === undefined) !== (v.lng === undefined)) ctx.addIssue({ code: "custom", path: ["lat"], message: "lat and lng must be provided together" });
    if (v.radiusKm !== undefined && !hasPoint) ctx.addIssue({ code: "custom", path: ["radiusKm"], message: "radiusKm requires lat and lng" });
    if (v.sort === "distance" && !hasPoint) ctx.addIssue({ code: "custom", path: ["sort"], message: "sort=distance requires lat and lng" });
    if (v.minFee !== undefined && v.maxFee !== undefined && v.minFee > v.maxFee) ctx.addIssue({ code: "custom", path: ["minFee"], message: "minFee cannot exceed maxFee" });
  });

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export const idParam = z.uuid();
export const localitiesQuerySchema = z.object({ city: z.string().trim().min(2).max(80) });

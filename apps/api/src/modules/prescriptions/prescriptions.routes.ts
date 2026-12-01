import { Router, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { enforceMfa, requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { PrescriptionsService } from "./prescriptions.service.js";
import { listQuerySchema, prescriptionSchema } from "./prescriptions.validators.js";

const uid = (req: { auth?: { userId: string } }) => req.auth!.userId;
const id = (req: { params: Record<string, unknown> }) => String(req.params.id);

/** The visit summary of one appointment. Mounted under /appointments; the service decides who may read or write. */
export function appointmentPrescriptionRoutes(svc: PrescriptionsService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.get("/:id/prescription", authenticate, enforceMfa, asyncH(async (req, res) => {
    res.setHeader("Cache-Control", "no-store"); // clinical content
    ok(req, res, await svc.get(uid(req), id(req)));
  }));
  r.put("/:id/prescription", authenticate, requirePermission("appointment:manage:assigned"), asyncH(async (req, res) => ok(req, res, await svc.save(uid(req), id(req), parse(prescriptionSchema, req.body)))));
  r.post("/:id/prescription/issue", authenticate, requirePermission("appointment:manage:assigned"), asyncH(async (req, res) => ok(req, res, await svc.issue(uid(req), id(req)))));
  return r;
}

/** The patient's own issued summaries. Mounted at /prescriptions. */
export function prescriptionListRoutes(svc: PrescriptionsService, authenticate: RequestHandler): Router {
  const r = Router();
  r.get("/", authenticate, requirePermission("medical_record:read:own"), asyncH(async (req, res) => {
    const q = parse(listQuerySchema, req.query);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const out = await svc.listForPatient(uid(req), { skip: (page - 1) * pageSize, take: pageSize });
    res.setHeader("Cache-Control", "no-store");
    ok(req, res, out.rows, { page: { page, pageSize, total: out.total, totalPages: Math.max(1, Math.ceil(out.total / pageSize)) } });
  }));
  return r;
}

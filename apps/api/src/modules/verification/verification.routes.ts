import { Router, type Request, type Response, type RequestHandler } from "express";
import { asyncH, ok, pageQuery, parse } from "../../platform/http.js";
import { uuidParams } from "../../platform/params.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import type { VerificationService } from "./verification.service.js";
import { queueQuerySchema, reviewSchema } from "./verification.validators.js";

/** Controller handlers are intentionally thin: parse → service → envelope. */
export function verificationRoutes(svc: VerificationService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const guard = [authenticate, requirePermission("provider:verify")];
  const admin = (req: Request) => req.auth!.userId;
  const id = (req: Request) => String(req.params.id);

  r.get("/verifications", ...guard, asyncH(async (req: Request, res: Response) => {
    const q = parse(queueQuerySchema, req.query);
    const { page, pageSize, skip, take } = pageQuery(req.query);
    const { rows, total } = await svc.queue(q.type, q.status, skip, take);
    ok(req, res, rows, { page: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  }));

  r.get("/doctors/:id", ...guard, asyncH(async (req, res) => ok(req, res, await svc.doctorDetail(admin(req), id(req), req))));
  r.post("/doctors/:id/review", ...guard, asyncH(async (req, res) => {
    const b = parse(reviewSchema, req.body);
    ok(req, res, await svc.reviewDoctor(admin(req), id(req), b.action, b.notes, req));
  }));

  r.get("/organizations/:id", ...guard, asyncH(async (req, res) => ok(req, res, await svc.organizationDetail(id(req)))));
  r.post("/organizations/:id/review", ...guard, asyncH(async (req, res) => {
    const b = parse(reviewSchema, req.body);
    ok(req, res, await svc.reviewOrganization(admin(req), id(req), b.action, b.notes, req));
  }));
  return r;
}

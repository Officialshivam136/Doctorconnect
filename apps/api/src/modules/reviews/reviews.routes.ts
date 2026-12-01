import { Router, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { ReviewsService } from "./reviews.service.js";
import { adminReviewsQuerySchema, createReviewSchema, hideReviewSchema, mineQuerySchema, patchReviewSchema, reportReviewSchema } from "./reviews.validators.js";

const uid = (req: { auth?: { userId: string } }) => req.auth!.userId;
const id = (req: { params: Record<string, unknown> }) => String(req.params.id);

/** The patient's review of one of their own visits. Mounted under /appointments. */
export function appointmentReviewRoutes(svc: ReviewsService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const can = requirePermission("review:create:own");
  r.get("/:id/review", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.forAppointment(uid(req), id(req)))));
  r.post("/:id/review", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.create(uid(req), id(req), parse(createReviewSchema, req.body)), {}, 201)));
  r.patch("/:id/review", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.update(uid(req), id(req), parse(patchReviewSchema, req.body)))));
  r.delete("/:id/review", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.remove(uid(req), id(req)))));
  return r;
}

/** A doctor's view of the reviews written about them. Mounted at /reviews. */
export function doctorReviewRoutes(svc: ReviewsService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const can = requirePermission("doctor:profile:manage:own");
  r.get("/mine", authenticate, can, asyncH(async (req, res) => {
    const q = parse(mineQuerySchema, req.query);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const out = await svc.mine(uid(req), { skip: (page - 1) * pageSize, take: pageSize });
    ok(req, res, { summary: out.summary, reviews: out.rows }, { page: { page, pageSize, total: out.total, totalPages: Math.max(1, Math.ceil(out.total / pageSize)) } });
  }));
  r.post("/:id/report", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.report(uid(req), id(req), parse(reportReviewSchema, req.body).reason))));
  return r;
}

/** Moderation. Mounted at /admin. */
export function adminReviewRoutes(svc: ReviewsService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const can = requirePermission("review:moderate");
  r.get("/reviews", authenticate, can, asyncH(async (req, res) => {
    const q = parse(adminReviewsQuerySchema, req.query);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const out = await svc.adminList({ status: q.status, reported: q.reported === "true", skip: (page - 1) * pageSize, take: pageSize });
    ok(req, res, out.rows, { page: { page, pageSize, total: out.total, totalPages: Math.max(1, Math.ceil(out.total / pageSize)) } });
  }));
  r.post("/reviews/:id/hide", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.hide(uid(req), id(req), parse(hideReviewSchema, req.body).reason))));
  r.post("/reviews/:id/publish", authenticate, can, asyncH(async (req, res) => ok(req, res, await svc.publish(uid(req), id(req)))));
  return r;
}

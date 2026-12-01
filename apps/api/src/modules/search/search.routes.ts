import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { notFound } from "../../platform/errors.js";
import type { SearchController } from "./search.controller.js";

const UUID = "([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})";

/**
 * Public, unauthenticated, read-only. Mounted BEFORE the authenticated /doctors router; the uuid pattern on :id
 * means /doctors/me never matches here and falls through to the authenticated doctor-profile routes.
 */
export function publicDoctorRoutes(c: SearchController, limiter: RequestHandler): Router {
  const r = Router();
  r.use(limiter);
  r.get("/", asyncH(c.search));
  r.get(`/:id${UUID}`, asyncH(c.doctor));
  // Any other id is simply not a doctor: 404 for everyone, not a login prompt. Only /doctors/me continues to the authenticated routes.
  r.get("/:id", (req, _res, next) => (req.params.id === "me" ? next() : next(notFound("Doctor not found"))));
  return r;
}

export function publicClinicRoutes(c: SearchController, limiter: RequestHandler): Router {
  const r = Router();
  r.use(limiter);
  r.get(`/:id${UUID}`, asyncH(c.clinic));
  r.get("/:id", (_req, _res, next) => next(notFound("Clinic not found")));
  return r;
}

export function locationRoutes(c: SearchController, limiter: RequestHandler): Router {
  const r = Router();
  r.use(limiter);
  r.get("/cities", asyncH(c.cities));
  r.get("/localities", asyncH(c.localities));
  return r;
}

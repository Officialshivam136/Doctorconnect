import { Router, type RequestHandler } from "express";
import { asyncH, ok } from "../../platform/http.js";
import { enforceMfa, requirePermission } from "../../platform/auth.middleware.js";
import type { OpsService } from "./ops.service.js";

export function opsRoutes(svc: OpsService, authenticate: RequestHandler): Router {
  const r = Router();
  r.get("/overview", authenticate, enforceMfa, requirePermission("analytics:read:platform"), asyncH(async (req, res) => ok(req, res, await svc.overview())));
  return r;
}

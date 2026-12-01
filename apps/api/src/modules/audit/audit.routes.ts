import { Router, type RequestHandler } from "express";
import { asyncH, ok, pageQuery } from "../../platform/http.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import type { AuditService } from "./audit.service.js";

export function auditRoutes(svc: AuditService, authenticate: RequestHandler): Router {
  const r = Router();
  r.get("/audit-logs", authenticate, requirePermission("audit:read"), asyncH(async (req, res) => {
    const { page, pageSize, skip, take } = pageQuery(req.query);
    const entity = typeof req.query.entity === "string" ? req.query.entity : undefined;
    const [rows, total] = await svc.list(skip, take, { entity });
    ok(req, res, rows, { page: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } });
  }));
  return r;
}

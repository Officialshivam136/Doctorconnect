import { Router, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import { adminUsersQuerySchema, suspendUserSchema, type AdminUsersService } from "./admin-users.service.js";

/** Account lookup for support agents and admins; suspension for admins only. Mounted at /admin. */
export function adminUsersRoutes(svc: AdminUsersService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  const read = requirePermission("user:read:any");
  const manage = requirePermission("user:manage:any");
  const uid = (req: { auth?: { userId: string } }) => req.auth!.userId;
  const id = (req: { params: Record<string, unknown> }) => String(req.params.id);

  r.get("/users", authenticate, read, asyncH(async (req, res) => {
    const q = parse(adminUsersQuerySchema, req.query);
    const page = q.page ?? 1, pageSize = q.pageSize ?? 20;
    const out = await svc.list({ q: q.q, role: q.role, status: q.status, skip: (page - 1) * pageSize, take: pageSize });
    ok(req, res, out.rows, { page: { page, pageSize, total: out.total, totalPages: Math.max(1, Math.ceil(out.total / pageSize)) } });
  }));
  r.get("/users/:id", authenticate, read, asyncH(async (req, res) => ok(req, res, await svc.get(uid(req), id(req)))));
  r.post("/users/:id/suspend", authenticate, manage, asyncH(async (req, res) => ok(req, res, await svc.suspend(uid(req), id(req), parse(suspendUserSchema, req.body).reason))));
  r.post("/users/:id/reinstate", authenticate, manage, asyncH(async (req, res) => ok(req, res, await svc.reinstate(uid(req), id(req)))));
  return r;
}

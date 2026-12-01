import { Router, type RequestHandler } from "express";
import { asyncH, ok, parse } from "../../platform/http.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { UsersService } from "./users.service.js";
import { dependentPatchSchema, dependentSchema, updateMeSchema } from "./users.validators.js";

export function usersRoutes(svc: UsersService, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.use(authenticate);
  const uid = (req: { auth?: { userId: string } }) => req.auth!.userId;
  r.get("/me", requirePermission("profile:read:own"), asyncH(async (req, res) => ok(req, res, await svc.me(uid(req)))));
  r.patch("/me", requirePermission("profile:update:own"), asyncH(async (req, res) =>
    ok(req, res, await svc.updateMe(uid(req), parse(updateMeSchema, req.body)))));

  const dep = requirePermission("dependent:manage:own");
  r.get("/me/dependents", dep, asyncH(async (req, res) => ok(req, res, await svc.listDependents(uid(req)))));
  r.post("/me/dependents", dep, asyncH(async (req, res) => ok(req, res, await svc.addDependent(uid(req), parse(dependentSchema, req.body)), {}, 201)));
  r.patch("/me/dependents/:id", dep, asyncH(async (req, res) => ok(req, res, await svc.updateDependent(uid(req), String(req.params.id), parse(dependentPatchSchema, req.body)))));
  r.delete("/me/dependents/:id", dep, asyncH(async (req, res) => { await svc.removeDependent(uid(req), String(req.params.id)); ok(req, res, { removed: true }); }));
  return r;
}

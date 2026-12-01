import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { uuidParams } from "../../platform/params.js";
import { requirePermission } from "../../platform/auth.middleware.js";
import type { DoctorsController } from "./doctors.controller.js";

export function specializationsRoutes(c: DoctorsController): Router {
  const r = Router();
  r.get("/", asyncH(c.specializations)); // public reference data
  return r;
}

export function doctorsRoutes(c: DoctorsController, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.use(authenticate, requirePermission("doctor:profile:manage:own"));
  r.post("/me", asyncH(c.create));
  r.get("/me", asyncH(c.me));
  r.patch("/me", asyncH(c.update));
  r.post("/me/submit", asyncH(c.submit));
  r.post("/me/credentials/upload-url", asyncH(c.uploadUrl));
  r.post("/me/credentials", asyncH(c.addCredential));
  r.get("/me/credentials", asyncH(c.credentials));
  r.delete("/me/credentials/:id", asyncH(c.deleteCredential));
  r.post("/me/credentials/:id/rescan", asyncH(c.rescanCredential));
  r.post("/me/clinics", asyncH(c.createPractice));
  r.get("/me/clinics", asyncH(c.clinics));
  return r;
}

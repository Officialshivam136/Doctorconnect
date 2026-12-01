import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { enforceMfa } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { ConsultationsController as C } from "./consultations.controller.js";

/** Video session for an online appointment. Only the patient and the doctor on it can reach these; everyone else gets 404. */
export function consultationsRoutes(c: C, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.get("/:id/video", authenticate, enforceMfa, asyncH(c.status));
  r.post("/:id/video/join", authenticate, enforceMfa, asyncH(c.join));
  r.post("/:id/video/end", authenticate, enforceMfa, asyncH(c.end));
  return r;
}

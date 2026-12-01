import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { enforceMfa } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { AvailabilityController as C } from "./availability.controller.js";

export function availabilityRoutes(c: C, authenticate: RequestHandler, publicLimiter: RequestHandler): Router {
  const r = uuidParams(Router(), ["doctorId", "ruleId", "exceptionId"]);

  // Public: open slots of a bookable doctor.
  r.get("/doctors/:doctorId/slots", publicLimiter, asyncH(c.slots));

  // Schedule management: the doctor, or (for rules at their own branches) the organization's owner/admin.
  // The service decides; anyone else gets 404.
  r.get("/doctors/:doctorId/rules", authenticate, enforceMfa, asyncH(c.rules));
  r.post("/doctors/:doctorId/rules", authenticate, enforceMfa, asyncH(c.createRule));
  r.patch("/doctors/:doctorId/rules/:ruleId", authenticate, enforceMfa, asyncH(c.updateRule));
  r.delete("/doctors/:doctorId/rules/:ruleId", authenticate, enforceMfa, asyncH(c.deleteRule));
  r.get("/doctors/:doctorId/leave", authenticate, enforceMfa, asyncH(c.leave));
  r.delete("/doctors/:doctorId/leave/:exceptionId", authenticate, enforceMfa, asyncH(c.deleteLeave));
  return r;
}

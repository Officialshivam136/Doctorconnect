import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { enforceMfa, requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { AppointmentsController as C } from "./appointments.controller.js";

export function appointmentsRoutes(c: C, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.use(authenticate, enforceMfa);
  // Booking is a patient capability. Everything else is authorized per appointment by the service
  // (patient / assigned doctor / organization staff); non-participants receive 404.
  r.post("/", requirePermission("appointment:create:own"), asyncH(c.book));
  r.get("/", asyncH(c.list));
  r.get("/:id", asyncH(c.get));
  r.post("/:id/cancel", asyncH(c.cancel));
  r.post("/:id/reschedule", asyncH(c.reschedule));
  r.post("/:id/reschedule-proposal", asyncH(c.proposeReschedule));
  r.post("/:id/reschedule-proposal/accept", asyncH(c.acceptProposal));
  r.post("/:id/reschedule-proposal/decline", asyncH(c.declineProposal));
  r.post("/:id/reschedule-proposal/withdraw", asyncH(c.withdrawProposal));
  r.post("/:id/approve", asyncH(c.approve));
  r.post("/:id/reject", asyncH(c.reject));
  r.post("/:id/check-in", asyncH(c.checkIn));
  r.post("/:id/start", asyncH(c.start));
  r.post("/:id/complete", asyncH(c.complete));
  r.post("/:id/no-show", asyncH(c.noShow));
  return r;
}

/** Creating leave can cancel appointments, so it lives with the appointment engine. Mounted under /availability. */
export function leaveRoutes(c: C, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["doctorId"]);
  r.post("/doctors/:doctorId/leave", authenticate, enforceMfa, asyncH(c.addLeave));
  return r;
}

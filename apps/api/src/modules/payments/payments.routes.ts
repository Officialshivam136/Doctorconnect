import express, { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import { enforceMfa, requirePermission } from "../../platform/auth.middleware.js";
import { uuidParams } from "../../platform/params.js";
import type { PaymentsController as C } from "./payments.controller.js";

export function paymentsRoutes(c: C, authenticate: RequestHandler, opts: { devSimulate?: boolean } = {}): Router {
  const r = uuidParams(Router(), ["appointmentId"]);
  r.use(authenticate, enforceMfa);
  r.post("/orders", requirePermission("payment:pay:own"), asyncH(c.createOrder));
  r.post("/verify", requirePermission("payment:pay:own"), asyncH(c.verify));
  if (opts.devSimulate) r.post("/dev/simulate", requirePermission("payment:pay:own"), asyncH(c.simulate)); // mock gateway only; see PaymentsService.simulateTestPayment
  r.get("/earnings", requirePermission("earnings:read:own"), asyncH(c.earnings));
  r.get("/appointments/:appointmentId", requirePermission("payment:pay:own"), asyncH(c.status));
  return r;
}

/** The gateway calls this without a session: authenticity is the HMAC signature over the raw body. */
export function webhookRoutes(c: C): Router {
  const r = Router();
  r.post("/razorpay", express.raw({ type: "*/*", limit: "256kb" }), asyncH(c.webhook));
  return r;
}

export function adminPaymentsRoutes(c: C, authenticate: RequestHandler): Router {
  const r = uuidParams(Router(), ["id"]);
  r.get("/refunds", authenticate, enforceMfa, requirePermission("payment:read:any"), asyncH(c.listRefunds));
  r.post("/refunds/:id/retry", authenticate, enforceMfa, requirePermission("payment:refund"), asyncH(c.retryRefund));
  return r;
}

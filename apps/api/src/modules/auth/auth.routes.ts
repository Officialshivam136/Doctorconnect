import { Router, type RequestHandler } from "express";
import { asyncH } from "../../platform/http.js";
import type { AuthController } from "./auth.controller.js";

export function authRoutes(c: AuthController, authenticate: RequestHandler, limiter: RequestHandler): Router {
  const r = Router();
  r.use(limiter);
  r.post("/otp/request", asyncH(c.requestOtp));
  r.post("/otp/verify", asyncH(c.verifyOtp));
  r.post("/register", asyncH(c.register));
  r.post("/register/verify", asyncH(c.verifyRegistration));
  r.post("/login", asyncH(c.login));
  r.post("/refresh", asyncH(c.refresh));
  r.post("/logout", authenticate, asyncH(c.logout));
  r.post("/password/forgot", asyncH(c.forgot));
  r.post("/password/reset", asyncH(c.reset));
  r.post("/mfa/enroll", authenticate, asyncH(c.mfaEnroll));
  r.post("/mfa/confirm", authenticate, asyncH(c.mfaConfirm));
  r.post("/mfa/verify", asyncH(c.mfaVerify));
  r.post("/mfa/recovery-codes", authenticate, asyncH(c.recoveryCodes));
  return r;
}

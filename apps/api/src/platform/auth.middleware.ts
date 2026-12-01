import type { RequestHandler } from "express";
import type { AuthService } from "../modules/auth/auth.service.js";
import { forbidden, unauthorized } from "./errors.js";
import { MFA_REQUIRED_ROLES, can, type Permission } from "./rbac.js";
import { asyncH } from "./http.js";

export const ACCESS_COOKIE = "dc_access";
export const REFRESH_COOKIE = "dc_refresh";
export const CSRF_COOKIE = "dc_csrf";
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Authenticates via Bearer header (mobile) or HTTP-only cookie (web). Cookie auth enforces CSRF double-submit. */
export function authenticate(auth: AuthService): RequestHandler {
  return asyncH(async (req, _res, next) => {
    const header = req.header("authorization");
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const cookie = req.cookies?.[ACCESS_COOKIE] as string | undefined;
    const token = bearer ?? cookie;
    if (!token) throw unauthorized();

    const via = bearer ? "bearer" : "cookie";
    if (via === "cookie" && !SAFE.has(req.method)) {
      const h = req.header("x-csrf-token");
      const c = req.cookies?.[CSRF_COOKIE];
      if (!h || !c || h !== c) throw forbidden("CSRF token missing or invalid", "CSRF_INVALID");
    }

    const claims = auth.verifyAccessToken(token);
    if (!claims) throw unauthorized("Invalid or expired token");
    const session = await auth.loadActiveSession(claims.sid);
    if (!session || session.userId !== claims.userId) throw unauthorized("Session is no longer valid");

    req.auth = { userId: session.userId, role: session.user.role, sessionId: session.id, mfaVerified: session.mfaVerified, via };
    next();
  });
}

/** Blocks privileged roles whose session has not completed MFA, for routes without a specific permission. */
export const enforceMfa: RequestHandler = (req, _res, next) => {
  const a = req.auth;
  if (!a) return next(unauthorized());
  if (MFA_REQUIRED_ROLES.has(a.role) && !a.mfaVerified) {
    return next(forbidden("Multi-factor authentication is required for this action", "MFA_REQUIRED"));
  }
  next();
};

/** Deny-by-default permission gate. Privileged roles must have completed MFA on this session. */
export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    const a = req.auth;
    if (!a) return next(unauthorized());
    if (!can(a.role, permission)) return next(forbidden());
    if (MFA_REQUIRED_ROLES.has(a.role) && !a.mfaVerified) {
      return next(forbidden("Multi-factor authentication is required for this action", "MFA_REQUIRED"));
    }
    next();
  };
}

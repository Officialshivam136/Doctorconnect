import type { Request, Response, CookieOptions } from "express";
import { randomBytes } from "node:crypto";
import type { Config } from "../../platform/config.js";
import { ACCESS_COOKIE, CSRF_COOKIE, REFRESH_COOKIE } from "../../platform/auth.middleware.js";
import { ok, parse } from "../../platform/http.js";
import { unauthorized } from "../../platform/errors.js";
import type { AuthService } from "./auth.service.js";
import type { AuthResult, ClientCtx, PublicUser, SessionTokens } from "./auth.types.js";
import * as v from "./auth.validators.js";

const ctxOf = (req: Request): ClientCtx => ({ userAgent: req.header("user-agent"), ip: req.ip });
const isWeb = (req: Request) => req.header("x-client") === "web";

export class AuthController {
  constructor(private svc: AuthService, private cfg: Config) {}

  private cookieOpts(maxAgeMs: number, httpOnly = true): CookieOptions {
    return { httpOnly, secure: this.cfg.COOKIE_SECURE, sameSite: "lax", path: "/", maxAge: maxAgeMs };
  }

  /** Web clients get HTTP-only cookies (tokens never reach JS); mobile clients get tokens in the body. */
  private sendSession(req: Request, res: Response, user: PublicUser, tokens: SessionTokens, extra: object = {}, status = 200) {
    if (isWeb(req)) {
      res.cookie(ACCESS_COOKIE, tokens.accessToken, this.cookieOpts(tokens.expiresIn * 1000));
      res.cookie(REFRESH_COOKIE, tokens.refreshToken, { ...this.cookieOpts(this.cfg.REFRESH_TTL_DAYS * 86_400_000), path: "/api/v1/auth" });
      res.cookie(CSRF_COOKIE, randomBytes(24).toString("base64url"), this.cookieOpts(this.cfg.REFRESH_TTL_DAYS * 86_400_000, false));
      return ok(req, res, { user, ...extra }, {}, status);
    }
    return ok(req, res, { user, tokens, ...extra }, {}, status);
  }

  private sendResult(req: Request, res: Response, r: AuthResult) {
    if (r.kind === "mfa_required") return ok(req, res, { mfaRequired: true, mfaToken: r.mfaToken });
    return this.sendSession(req, res, r.user, r.tokens, { mfaEnrollmentRequired: r.mfaEnrollmentRequired });
  }

  requestOtp = async (req: Request, res: Response) => {
    const { channel, target } = parse(v.otpRequestSchema, req.body);
    await this.svc.requestOtp(channel, target, "LOGIN");
    ok(req, res, { sent: true }, {}, 202);
  };

  verifyOtp = async (req: Request, res: Response) => {
    const b = parse(v.otpVerifySchema, req.body);
    this.sendResult(req, res, await this.svc.verifyOtpLogin(b.channel, b.target, b.code, b.fullName, ctxOf(req)));
  };

  register = async (req: Request, res: Response) => {
    await this.svc.register(parse(v.registerSchema, req.body));
    ok(req, res, { verificationSent: true }, {}, 202); // identical whether or not the email existed
  };

  verifyRegistration = async (req: Request, res: Response) => {
    const b = parse(v.registerVerifySchema, req.body);
    this.sendResult(req, res, await this.svc.verifyRegistration(b.email, b.code, ctxOf(req)));
  };

  login = async (req: Request, res: Response) => {
    const b = parse(v.loginSchema, req.body);
    this.sendResult(req, res, await this.svc.login(b.email, b.password, ctxOf(req)));
  };

  refresh = async (req: Request, res: Response) => {
    const body = parse(v.refreshSchema, req.body ?? {});
    const token = body.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (!token) throw unauthorized("Refresh token required");
    if (!body.refreshToken && req.header("x-csrf-token") !== req.cookies?.[CSRF_COOKIE]) throw unauthorized("CSRF token missing or invalid");
    const r = await this.svc.refresh(token, ctxOf(req));
    this.sendSession(req, res, r.user, r.tokens);
  };

  logout = async (req: Request, res: Response) => {
    await this.svc.logout(req.auth!.sessionId, req.auth!.userId);
    res.clearCookie(ACCESS_COOKIE, { path: "/" });
    res.clearCookie(REFRESH_COOKIE, { path: "/api/v1/auth" });
    res.clearCookie(CSRF_COOKIE, { path: "/" });
    ok(req, res, { loggedOut: true });
  };

  forgot = async (req: Request, res: Response) => {
    await this.svc.forgotPassword(parse(v.forgotSchema, req.body).email);
    ok(req, res, { sent: true }, {}, 202);
  };

  reset = async (req: Request, res: Response) => {
    const b = parse(v.resetSchema, req.body);
    await this.svc.resetPassword(b.email, b.code, b.newPassword);
    ok(req, res, { reset: true });
  };

  mfaEnroll = async (req: Request, res: Response) => ok(req, res, await this.svc.mfaEnroll(req.auth!.userId));

  mfaConfirm = async (req: Request, res: Response) => {
    const r = await this.svc.mfaConfirm(req.auth!.userId, req.auth!.sessionId, parse(v.mfaConfirmSchema, req.body).code);
    ok(req, res, { mfaEnabled: true, ...r });
  };

  recoveryCodes = async (req: Request, res: Response) =>
    ok(req, res, await this.svc.regenerateRecoveryCodes(req.auth!.userId, req.auth!.mfaVerified), {}, 201);

  mfaVerify = async (req: Request, res: Response) => {
    const b = parse(v.mfaVerifySchema, req.body);
    const r = await this.svc.mfaVerify(b.mfaToken, b.code, ctxOf(req));
    this.sendSession(req, res, r.user, r.tokens, { usedRecovery: r.usedRecovery, recoveryCodesRemaining: r.recoveryCodesRemaining });
  };
}

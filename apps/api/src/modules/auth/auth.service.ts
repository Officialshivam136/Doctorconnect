import type { PrismaClient, User, OtpPurpose, OtpChannel } from "@prisma/client";
import jwt from "jsonwebtoken";
import { generateSecret, generateSync, generateURI } from "otplib";
import type { Config } from "../../platform/config.js";
import { AppError, badRequest, forbidden, tooMany, unauthorized } from "../../platform/errors.js";
import { MFA_REQUIRED_ROLES } from "../../platform/rbac.js";
import { isDemoAccount } from "../../demo/accounts.js";
import type { OtpSender } from "../../adapters/notify.js";
import type { AuditService } from "../audit/audit.service.js";
import {
  decrypt, encrypt, hashPassword, hmac, newOtpCode, newRefreshToken, safeEqual, sha256, verifyPassword,
} from "./crypto.js";
import type { AuthResult, ClientCtx, PublicUser, SessionTokens } from "./auth.types.js";
import { randomBytes, randomUUID } from "node:crypto";

const ISSUER = "doctorconnect";
/** Tokens are signed and verified with exactly this algorithm. Pinning it means a token cannot choose a weaker or different one. */
const JWT_ALG = "HS256" as const;
const RECOVERY_RE = /^[0-9a-f]{5}-[0-9a-f]{5}$/i;
const INVALID_OTP = () => new AppError("INVALID_OTP", 400, "The code is invalid or has expired");
/** The wrong-guess budget of this code is spent. Said plainly so the person asks for a new code instead of retyping the same one. */
const OTP_ATTEMPTS_EXCEEDED = () => new AppError("OTP_ATTEMPTS_EXCEEDED", 400, "Too many wrong codes. Request a new code.");
const INVALID_CREDS = () => new AppError("INVALID_CREDENTIALS", 401, "Incorrect email or password");

export const toPublicUser = (u: User): PublicUser => ({
  id: u.id, fullName: u.fullName, role: u.role, email: u.email, phone: u.phone, locale: u.locale,
});

export class AuthService {
  constructor(
    private prisma: PrismaClient,
    private cfg: Config,
    private otpSender: OtpSender,
    private audit: AuditService,
  ) {}

  // ───────────── OTP ─────────────
  private otpHash(target: string, purpose: OtpPurpose, code: string) {
    return hmac(this.cfg.OTP_HMAC_SECRET, `${target}:${purpose}:${code}`);
  }

  /** Always resolves the same way regardless of whether an account exists (no enumeration). */
  async requestOtp(channel: OtpChannel, target: string, purpose: OtpPurpose) {
    const since = new Date(Date.now() - 10 * 60_000);
    const recent = await this.prisma.otpChallenge.count({ where: { target, purpose, createdAt: { gte: since } } });
    if (recent >= this.cfg.OTP_MAX_REQUESTS_PER_10_MIN) throw tooMany("Too many codes requested. Try again in a few minutes.");

    const code = newOtpCode();
    await this.prisma.otpChallenge.create({
      data: {
        target, channel, purpose,
        codeHash: this.otpHash(target, purpose, code),
        expiresAt: new Date(Date.now() + this.cfg.OTP_TTL_SEC * 1000),
      },
    });
    await this.otpSender.send({ channel, target, code, purpose });
  }

  /** Validates and consumes an OTP. Every attempt is counted; a code is single-use. */
  private async consumeOtp(target: string, purpose: OtpPurpose, code: string) {
    const ch = await this.prisma.otpChallenge.findFirst({
      where: { target, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
    });
    if (!ch) throw INVALID_OTP();

    // Atomically count the attempt; refuses once the budget is spent (also under concurrency).
    const counted = await this.prisma.otpChallenge.updateMany({
      where: { id: ch.id, consumedAt: null, attempts: { lt: this.cfg.OTP_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count === 0) throw OTP_ATTEMPTS_EXCEEDED();

    if (!safeEqual(ch.codeHash, this.otpHash(target, purpose, code))) throw INVALID_OTP();

    const used = await this.prisma.otpChallenge.updateMany({ where: { id: ch.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (used.count === 0) throw INVALID_OTP(); // lost a race with a concurrent use
  }

  /** OTP login. First successful verification for an unknown phone/email registers a PATIENT. */
  async verifyOtpLogin(channel: OtpChannel, target: string, code: string, fullName: string | undefined, ctx: ClientCtx) {
    await this.consumeOtp(target, "LOGIN", code);
    const where = channel === "SMS" ? { phone: target } : { email: target };
    let user = await this.prisma.user.findFirst({ where: { ...where, deletedAt: null } });
    if (!user) {
      user = await this.prisma.user.create({
        data: { ...where, fullName: fullName ?? "Patient", role: "PATIENT", patient: { create: {} } },
      });
      await this.audit.record({ actorId: user.id, action: "auth.register", entity: "User", entityId: user.id, metadata: { via: "otp" } });
    }
    this.assertUsable(user);
    return this.completeLogin(user, ctx, "otp");
  }

  // ───────────── Email + password ─────────────
  async register(input: { email: string; password: string; fullName: string; role: "PATIENT" | "DOCTOR" | "CLINIC_ADMIN" | "HOSPITAL_ADMIN" }) {
    // Hashed BEFORE looking the address up, so an address that already has an account takes as long to answer as a new one.
    const passwordHash = await hashPassword(input.password);
    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing && existing.status !== "PENDING_VERIFICATION") return; // silent: no enumeration
    if (!existing) {
      await this.prisma.user.create({
        data: {
          email: input.email, fullName: input.fullName, role: input.role, passwordHash, status: "PENDING_VERIFICATION",
          ...(input.role === "PATIENT" && { patient: { create: {} } }),
        },
      });
    } else {
      // The address is claimed but nobody has proved they own it. Whoever registers LAST is the one who will receive the code, so
      // their details win. Keeping the first claimant's password would let anyone pre-register someone else's email, wait for the real
      // owner to verify it, and then sign in to the owner's account.
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: existing.id }, data: { fullName: input.fullName, role: input.role, passwordHash, failedLogins: 0, lockedUntil: null } });
        await tx.session.updateMany({ where: { userId: existing.id, revokedAt: null }, data: { revokedAt: new Date() } });
        if (input.role === "PATIENT") await tx.patient.upsert({ where: { userId: existing.id }, update: {}, create: { userId: existing.id } });
        else await tx.patient.deleteMany({ where: { userId: existing.id, appointments: { none: {} } } });
      });
    }
    await this.requestOtp("EMAIL", input.email, "REGISTER");
  }

  async verifyRegistration(email: string, code: string, ctx: ClientCtx) {
    await this.consumeOtp(email, "REGISTER", code);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.deletedAt) throw INVALID_OTP();
    const activated = await this.prisma.user.update({ where: { id: user.id }, data: { status: "ACTIVE" } });
    await this.audit.record({ actorId: user.id, action: "auth.register", entity: "User", entityId: user.id, metadata: { via: "email" } });
    return this.completeLogin(activated, ctx, "register");
  }

  async login(email: string, password: string, ctx: ClientCtx) {
    const user = await this.prisma.user.findFirst({ where: { email, deletedAt: null } });
    if (user?.lockedUntil && user.lockedUntil > new Date()) {
      throw new AppError("ACCOUNT_LOCKED", 429, "Too many failed attempts. Try again later.");
    }
    const ok = await verifyPassword(user?.passwordHash, password);
    if (!user || !ok) {
      if (user) await this.registerFailure(user);
      await this.audit.record({ actorId: user?.id, action: "auth.login_failed", entity: "User", entityId: user?.id });
      throw INVALID_CREDS();
    }
    if (user.status === "PENDING_VERIFICATION") throw new AppError("EMAIL_NOT_VERIFIED", 403, "Please verify your email first");
    this.assertUsable(user);
    return this.completeLogin(user, ctx, "password");
  }

  private async registerFailure(user: User) {
    const failed = user.failedLogins + 1;
    const lock = failed >= this.cfg.LOGIN_MAX_FAILURES;
    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: lock ? 0 : failed, ...(lock && { lockedUntil: new Date(Date.now() + this.cfg.LOGIN_LOCK_MINUTES * 60_000) }) },
    });
  }

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findFirst({ where: { email, deletedAt: null, status: "ACTIVE" } });
    if (!user) return; // silent
    await this.requestOtp("EMAIL", email, "PASSWORD_RESET");
  }

  async resetPassword(email: string, code: string, newPassword: string) {
    await this.consumeOtp(email, "PASSWORD_RESET", code);
    const user = await this.prisma.user.findFirst({ where: { email, deletedAt: null } });
    if (!user) throw INVALID_OTP();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(newPassword), failedLogins: 0, lockedUntil: null } }),
      this.prisma.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.audit.record({ actorId: user.id, action: "auth.password_reset", entity: "User", entityId: user.id });
  }

  // ───────────── Sessions & tokens ─────────────
  private assertUsable(user: User) {
    if (user.status === "SUSPENDED" || user.deletedAt) throw forbidden("This account is not active", "ACCOUNT_DISABLED");
  }

  private async completeLogin(user: User, ctx: ClientCtx, via: string): Promise<AuthResult> {
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
    if (user.mfaEnabled) {
      const mfaToken = jwt.sign({ sub: user.id, purpose: "mfa" }, this.cfg.JWT_ACCESS_SECRET, { expiresIn: 300, issuer: ISSUER, algorithm: JWT_ALG });
      return { kind: "mfa_required", mfaToken };
    }
    // A public demo's shared sample accounts skip two-step set-up (nobody could share a phone's authenticator). Only in DEMO_MODE, which production refuses.
    const demo = this.cfg.DEMO_MODE && isDemoAccount(user.email);
    const tokens = await this.issueSession(user, ctx, { mfaVerified: demo });
    await this.audit.record({ actorId: user.id, action: "auth.login", entity: "User", entityId: user.id, metadata: { via } });
    return { kind: "session", user: toPublicUser(user), tokens, mfaEnrollmentRequired: !demo && MFA_REQUIRED_ROLES.has(user.role) };
  }

  private async issueSession(user: User, ctx: ClientCtx, opts: { mfaVerified: boolean; familyId?: string }): Promise<SessionTokens> {
    const refreshToken = newRefreshToken();
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        familyId: opts.familyId ?? randomUUID(),
        tokenHash: sha256(refreshToken),
        mfaVerified: opts.mfaVerified,
        userAgent: ctx.userAgent?.slice(0, 255),
        ip: ctx.ip,
        expiresAt: new Date(Date.now() + this.cfg.REFRESH_TTL_DAYS * 86_400_000),
      },
    });
    const accessToken = jwt.sign({ role: user.role, sid: session.id, mfa: opts.mfaVerified }, this.cfg.JWT_ACCESS_SECRET, {
      subject: user.id, expiresIn: this.cfg.ACCESS_TTL_SEC, issuer: ISSUER, algorithm: JWT_ALG,
    });
    return { accessToken, refreshToken, expiresIn: this.cfg.ACCESS_TTL_SEC };
  }

  /** Rotating refresh. Presenting an already-rotated token means theft: the whole family is revoked. */
  async refresh(refreshToken: string, ctx: ClientCtx): Promise<{ user: PublicUser; tokens: SessionTokens }> {
    const session = await this.prisma.session.findUnique({ where: { tokenHash: sha256(refreshToken) }, include: { user: true } });
    if (!session || session.revokedAt || session.expiresAt < new Date()) throw unauthorized("Session expired");
    if (session.rotatedAt) {
      await this.prisma.session.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record({ actorId: session.userId, action: "auth.refresh_reuse_detected", entity: "Session", entityId: session.id });
      throw unauthorized("Session expired");
    }
    const claimed = await this.prisma.session.updateMany({ where: { id: session.id, rotatedAt: null }, data: { rotatedAt: new Date() } });
    if (claimed.count === 0) throw unauthorized("Session expired"); // concurrent refresh with the same token
    this.assertUsable(session.user);
    const tokens = await this.issueSession(session.user, ctx, { mfaVerified: session.mfaVerified, familyId: session.familyId });
    return { user: toPublicUser(session.user), tokens };
  }

  async logout(sessionId: string, userId: string) {
    const s = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!s) return;
    await this.prisma.session.updateMany({ where: { familyId: s.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.record({ actorId: userId, action: "auth.logout", entity: "Session", entityId: sessionId });
  }

  /** Used by the auth middleware on every request: revocation takes effect immediately. */
  async loadActiveSession(sessionId: string) {
    const s = await this.prisma.session.findUnique({ where: { id: sessionId }, include: { user: true } });
    if (!s || s.revokedAt || s.expiresAt < new Date()) return null;
    if (s.user.status !== "ACTIVE" || s.user.deletedAt) return null;
    return s;
  }

  verifyAccessToken(token: string) {
    try {
      const p = jwt.verify(token, this.cfg.JWT_ACCESS_SECRET, { issuer: ISSUER, algorithms: [JWT_ALG] }) as jwt.JwtPayload;
      if (!p.sid || !p.sub || p.purpose) return null; // purpose-bound tokens (e.g. MFA) are not access tokens
      return { userId: p.sub, sid: p.sid as string };
    } catch {
      return null;
    }
  }

  // ───────────── MFA (TOTP) ─────────────
  async mfaEnroll(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (this.cfg.DEMO_MODE && isDemoAccount(user.email)) throw forbidden("Two-step verification cannot be changed on the shared demo accounts", "DEMO_READ_ONLY");
    if (user.mfaEnabled) throw badRequest("MFA is already enabled");
    const secret = generateSecret();
    const secretEnc = encrypt(secret, this.cfg.MFA_ENC_KEY);
    await this.prisma.mfaSecret.upsert({
      where: { userId }, create: { userId, secretEnc }, update: { secretEnc, confirmedAt: null },
    });
    const label = user.email ?? user.phone ?? user.id;
    return { secret, otpauthUrl: generateURI({ issuer: "DoctorConnect", label, secret }) };
  }

  /**
   * Validates a TOTP code (or, when allowed, a one-time recovery code).
   * - TOTP replay protection: the matched 30s step is recorded atomically; a code from a step at or before
   *   the last accepted one is rejected, so a code shoulder-surfed or intercepted cannot be reused.
   * - Recovery codes are single-use (hashed at rest).
   * Failures count toward the account lockout.
   */
  private async checkSecondFactor(userId: string, code: string, allowRecovery: boolean) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.lockedUntil && user.lockedUntil > new Date()) throw new AppError("ACCOUNT_LOCKED", 429, "Too many failed attempts. Try again later.");
    const row = await this.prisma.mfaSecret.findUnique({ where: { userId } });
    const fail = async () => {
      await this.registerFailure(user);
      throw new AppError("INVALID_MFA_CODE", 401, "Invalid authentication code");
    };
    if (!row) return fail();

    let usedRecovery = false;
    if (/^\d{6}$/.test(code)) {
      const secret = decrypt(row.secretEnc, this.cfg.MFA_ENC_KEY);
      const now = Math.floor(Date.now() / 1000 / 30);
      const step = [now - 1, now, now + 1].find((st) => safeEqual(generateSync({ secret, epoch: st * 30 }), code));
      if (step === undefined) return fail();
      const claimed = await this.prisma.mfaSecret.updateMany({
        where: { id: row.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
        data: { lastUsedStep: step },
      });
      if (claimed.count === 0) return fail(); // replay of an already-used (or older) code
    } else if (allowRecovery && RECOVERY_RE.test(code)) {
      const used = await this.prisma.mfaRecoveryCode.updateMany({
        where: { userId, codeHash: sha256(code.toLowerCase()), usedAt: null },
        data: { usedAt: new Date() },
      });
      if (used.count === 0) return fail();
      usedRecovery = true;
    } else {
      return fail();
    }
    await this.prisma.user.update({ where: { id: userId }, data: { failedLogins: 0 } });
    return { user, row, usedRecovery };
  }

  private async issueRecoveryCodes(userId: string, db: Pick<PrismaClient, "mfaRecoveryCode">) {
    const codes = Array.from({ length: 10 }, () => {
      const raw = randomBytes(8).toString("hex").slice(0, 10);
      return raw.slice(0, 5) + "-" + raw.slice(5);
    });
    await db.mfaRecoveryCode.deleteMany({ where: { userId } }); // a new set invalidates the old one
    await db.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: sha256(c) })) });
    return codes; // shown to the user once; only hashes are stored
  }

  /** Confirms enrollment; upgrades the *current* session to MFA-verified and returns one-time recovery codes. */
  async mfaConfirm(userId: string, sessionId: string, code: string) {
    const { row } = await this.checkSecondFactor(userId, code, false);
    const recoveryCodes = await this.prisma.$transaction(async (tx) => {
      await tx.mfaSecret.update({ where: { id: row.id }, data: { confirmedAt: new Date() } });
      await tx.user.update({ where: { id: userId }, data: { mfaEnabled: true } });
      await tx.session.update({ where: { id: sessionId }, data: { mfaVerified: true } });
      return this.issueRecoveryCodes(userId, tx);
    });
    await this.audit.record({ actorId: userId, action: "auth.mfa_enabled", entity: "User", entityId: userId });
    return { recoveryCodes };
  }

  /** Regenerates recovery codes. Requires a session that already passed MFA. */
  async regenerateRecoveryCodes(userId: string, mfaVerified: boolean) {
    if (!mfaVerified) throw forbidden("Multi-factor authentication is required for this action", "MFA_REQUIRED");
    const recoveryCodes = await this.issueRecoveryCodes(userId, this.prisma);
    await this.audit.record({ actorId: userId, action: "auth.recovery_codes_regenerated", entity: "User", entityId: userId });
    return { recoveryCodes };
  }

  async mfaVerify(mfaToken: string, code: string, ctx: ClientCtx) {
    let sub: string;
    try {
      const p = jwt.verify(mfaToken, this.cfg.JWT_ACCESS_SECRET, { issuer: ISSUER, algorithms: [JWT_ALG] }) as jwt.JwtPayload;
      if (p.purpose !== "mfa" || !p.sub) throw new Error();
      sub = p.sub;
    } catch {
      throw unauthorized("MFA session expired. Please sign in again.");
    }
    const { user, usedRecovery } = await this.checkSecondFactor(sub, code, true);
    this.assertUsable(user);
    const tokens = await this.issueSession(user, ctx, { mfaVerified: true });
    await this.audit.record({ actorId: user.id, action: "auth.login", entity: "User", entityId: user.id, metadata: { via: usedRecovery ? "mfa_recovery" : "mfa" } });
    const recoveryCodesRemaining = await this.prisma.mfaRecoveryCode.count({ where: { userId: user.id, usedAt: null } });
    return { user: toPublicUser(user), tokens, usedRecovery, recoveryCodesRemaining };
  }
}

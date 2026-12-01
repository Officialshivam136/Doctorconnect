import type { Role } from "@prisma/client";

export type AuthContext = {
  userId: string;
  role: Role;
  sessionId: string;
  mfaVerified: boolean;
  via: "bearer" | "cookie";
};

export type SessionTokens = { accessToken: string; refreshToken: string; expiresIn: number };
export type ClientCtx = { userAgent?: string; ip?: string };
export type AuthResult =
  | { kind: "session"; user: PublicUser; tokens: SessionTokens; mfaEnrollmentRequired: boolean }
  | { kind: "mfa_required"; mfaToken: string };
export type PublicUser = { id: string; fullName: string; role: Role; email: string | null; phone: string | null; locale: string };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

import pino from "pino";

// Secrets/tokens/OTPs must never reach logs.
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  "*.password",
  "*.newPassword",
  "*.code",
  "*.otp",
  "*.refreshToken",
  "*.accessToken",
  "*.mfaToken",
  "*.token",
  "*.passwordHash",
];

export function createLogger(level = "info") {
  return pino({ level, redact: { paths: REDACT_PATHS, censor: "[REDACTED]" } });
}
export type Logger = ReturnType<typeof createLogger>;

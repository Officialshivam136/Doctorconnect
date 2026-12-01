import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import argon2 from "argon2";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newRefreshToken = () => randomBytes(32).toString("base64url");
export const newOtpCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export const hmac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest("hex");
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const hashPassword = (pw: string) => argon2.hash(pw, { type: argon2.argon2id });
let dummy: Promise<string> | undefined;
/** Verify against a dummy hash when the user doesn't exist, to equalize timing. */
export async function verifyPassword(hash: string | null | undefined, pw: string) {
  if (!hash) {
    dummy ??= hashPassword("dummy-password-for-timing");
    await argon2.verify(await dummy, pw).catch(() => false);
    return false;
  }
  return argon2.verify(hash, pw).catch(() => false);
}

// AES-256-GCM for TOTP secrets at rest.
const key = (k: string) => createHash("sha256").update(k).digest();
export function encrypt(plain: string, k: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(k), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
export function decrypt(blob: string, k: string) {
  const [iv, tag, enc] = blob.split(".").map((p) => Buffer.from(p, "base64")) as [Buffer, Buffer, Buffer];
  const d = createDecipheriv("aes-256-gcm", key(k), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

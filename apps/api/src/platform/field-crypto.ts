import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Field-level encryption for sensitive free text stored in the database (AES-256-GCM, random IV per value).
 * Stored values carry a version prefix, so a value written before encryption existed (no prefix) is still readable and
 * a future key or algorithm change can be told apart. A wrong key or tampered value throws; callers must not log the plaintext.
 */
const PREFIX = "enc:v1:";
const key = (k: string) => createHash("sha256").update(k).digest();

export function sealField(plain: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(secret), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return PREFIX + [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}

export function openField(stored: string, secret: string): string {
  if (!stored.startsWith(PREFIX)) return stored; // legacy plaintext
  const [iv, tag, enc] = stored.slice(PREFIX.length).split(".").map((p) => Buffer.from(p, "base64")) as [Buffer, Buffer, Buffer];
  const d = createDecipheriv("aes-256-gcm", key(secret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export const isSealed = (s: string) => s.startsWith(PREFIX);

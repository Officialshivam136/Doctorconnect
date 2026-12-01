import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export type UploadTicket = {
  url: string;
  /** Form fields that must accompany the file in a multipart POST (S3 policy fields). Empty for simple PUT-style providers. */
  fields: Record<string, string>;
  method: "POST" | "PUT";
  expiresInSec: number;
};

/** Private object storage boundary. Objects are never public; access is via short-lived signed URLs. */
export interface StorageProvider {
  createUploadUrl(key: string, contentType: string, maxBytes: number): Promise<UploadTicket>;
  createDownloadUrl(key: string, ttlSec: number): Promise<string>;
  /** Reads an object (for scanning). Resolves null when it does not exist; rejects if larger than maxBytes. */
  read(key: string, maxBytes: number): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
}

export const ALLOWED_DOC_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
const UPLOAD_TTL_SEC = 300;

/** Builds a namespaced, unguessable key. The prefix is what ownership checks rely on. */
/**
 * True only for a key this module would have issued for this doctor: their own prefix, then ONE file name made of the characters
 * credentialKey allows. Anything with `..`, extra slashes or other characters is refused, so no storage backend can be made to
 * resolve a key into another doctor's folder.
 */
export function isCredentialKeyOf(doctorId: string, key: string): boolean {
  const prefix = `credentials/${doctorId}/`;
  if (!key.startsWith(prefix)) return false;
  const name = key.slice(prefix.length);
  return /^[\w.-]{1,200}$/.test(name) && !name.includes("..");
}

export function credentialKey(doctorId: string, filename: string) {
  // Runs of dots collapse to one, so an issued key never contains ".." (isCredentialKeyOf refuses that sequence).
  const safe = filename.replace(/[^\w.-]+/g, "_").replace(/\.{2,}/g, ".").slice(-80);
  return `credentials/${doctorId}/${randomUUID()}-${safe}`;
}

/**
 * Development/test adapter. It does NOT store anything; it returns well-formed placeholder URLs so the
 * flow can be exercised. Refused in production by loadConfig().
 */
export class MockStorage implements StorageProvider {
  /** In-memory objects so tests can "upload" without a network. */
  readonly objects = new Map<string, Buffer>();
  put(key: string, content: Buffer | string) {
    this.objects.set(key, Buffer.from(content));
  }
  async read(key: string, maxBytes: number) {
    const o = this.objects.get(key);
    if (!o) return null;
    if (o.length > maxBytes) throw new Error("Object too large");
    return o;
  }
  async remove(key: string) {
    this.objects.delete(key);
  }
  async createUploadUrl(key: string): Promise<UploadTicket> {
    return { url: `https://storage.invalid/upload/${encodeURIComponent(key)}?sig=mock`, fields: {}, method: "PUT", expiresInSec: UPLOAD_TTL_SEC };
  }
  async createDownloadUrl(key: string, ttlSec: number) {
    return `https://storage.invalid/download/${encodeURIComponent(key)}?sig=mock&ttl=${ttlSec}`;
  }
}

export type S3Options = { bucket: string; region: string; kmsKeyId?: string; client?: S3Client };

/**
 * Amazon S3 adapter. Uploads use a presigned POST whose signed policy *enforces* (server-side, at S3):
 *   - the exact object key (no path games),
 *   - the declared Content-Type,
 *   - a content-length range of 1..maxBytes,
 *   - server-side encryption with KMS (aws:kms), optionally with a specific key.
 * Downloads are short-lived presigned GETs served as attachments (never rendered inline in our origin).
 * The bucket itself must block public access and enable default encryption; that is infrastructure, not code.
 * NOTE: not exercised against a live bucket in this repository; presigning is tested offline.
 */
export class S3Storage implements StorageProvider {
  private client: S3Client;
  constructor(private opts: S3Options) {
    this.client = opts.client ?? new S3Client({ region: opts.region });
  }

  async createUploadUrl(key: string, contentType: string, maxBytes: number): Promise<UploadTicket> {
    const sse: Record<string, string> = { "x-amz-server-side-encryption": "aws:kms" };
    if (this.opts.kmsKeyId) sse["x-amz-server-side-encryption-aws-kms-key-id"] = this.opts.kmsKeyId;
    const { url, fields } = await createPresignedPost(this.client, {
      Bucket: this.opts.bucket,
      Key: key,
      Expires: UPLOAD_TTL_SEC,
      Fields: { "Content-Type": contentType, ...sse },
      Conditions: [
        ["content-length-range", 1, maxBytes],
        ["eq", "$Content-Type", contentType],
        ...Object.entries(sse).map(([k, v]) => ["eq", `$${k}`, v] as ["eq", string, string]),
      ],
    });
    return { url, fields, method: "POST", expiresInSec: UPLOAD_TTL_SEC };
  }

  async read(key: string, maxBytes: number) {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: key }));
      if ((out.ContentLength ?? 0) > maxBytes) throw new Error("Object too large");
      const bytes = Buffer.from(await out.Body!.transformToByteArray());
      if (bytes.length > maxBytes) throw new Error("Object too large");
      return bytes;
    } catch (e) {
      if ((e as { name?: string }).name === "NoSuchKey") return null;
      throw e;
    }
  }

  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: key }));
  }

  createDownloadUrl(key: string, ttlSec: number) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.opts.bucket, Key: key, ResponseContentDisposition: "attachment" }),
      { expiresIn: ttlSec },
    );
  }
}

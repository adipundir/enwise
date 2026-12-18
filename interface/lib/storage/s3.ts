import "server-only";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * File storage on an S3-compatible bucket (self-hosted MinIO next to the app).
 *
 *   S3_BUCKET             bucket name, objects are public-read (unguessable keys)
 *   S3_PUBLIC_ENDPOINT    https://files.enwise.app  - what browsers and agents see;
 *                         presigned PUT URLs are signed for this host
 *   S3_INTERNAL_ENDPOINT  http://minio:9000         - server-side writes (optional;
 *                         falls back to the public endpoint)
 *   S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY / S3_REGION
 *
 * Public object URL: `${S3_PUBLIC_ENDPOINT}/${S3_BUCKET}/${key}` (path style).
 */

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

export function storageConfigured(): boolean {
  return Boolean(
    env("S3_BUCKET") && env("S3_PUBLIC_ENDPOINT") && env("S3_ACCESS_KEY_ID") && env("S3_SECRET_ACCESS_KEY"),
  );
}

function client(endpoint: string): S3Client {
  return new S3Client({
    endpoint,
    region: env("S3_REGION") ?? "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: env("S3_ACCESS_KEY_ID")!,
      secretAccessKey: env("S3_SECRET_ACCESS_KEY")!,
    },
  });
}

let internalClient: S3Client | null = null;
let publicClient: S3Client | null = null;

function internal(): S3Client {
  internalClient ??= client(env("S3_INTERNAL_ENDPOINT") ?? env("S3_PUBLIC_ENDPOINT")!);
  return internalClient;
}

function presigner(): S3Client {
  publicClient ??= client(env("S3_PUBLIC_ENDPOINT")!);
  return publicClient;
}

/** Public, permanent URL of an object. */
export function publicUrl(key: string): string {
  const base = env("S3_PUBLIC_ENDPOINT")!.replace(/\/+$/, "");
  return `${base}/${env("S3_BUCKET")}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/** Server-side upload. Returns the public URL. */
export async function putObject(key: string, body: Buffer, contentType: string): Promise<string> {
  await internal().send(
    new PutObjectCommand({
      Bucket: env("S3_BUCKET"),
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentLength: body.byteLength,
    }),
  );
  return publicUrl(key);
}

/**
 * A presigned PUT for one object. The caller must send exactly this
 * Content-Type (it is part of the signature).
 */
export async function presignPut(key: string, contentType: string, expiresInSeconds: number): Promise<string> {
  return getSignedUrl(
    presigner(),
    new PutObjectCommand({ Bucket: env("S3_BUCKET"), Key: key, ContentType: contentType }),
    { expiresIn: expiresInSeconds, signableHeaders: new Set(["content-type"]) },
  );
}

/** True when `url` points into our own bucket (a URL we minted). */
export function isOwnFileUrl(url: string): boolean {
  const base = env("S3_PUBLIC_ENDPOINT");
  const bucket = env("S3_BUCKET");
  if (!base || !bucket) return false;
  try {
    const u = new URL(url);
    const b = new URL(base);
    return u.protocol === "https:" && u.host === b.host && u.pathname.startsWith(`/${bucket}/`);
  } catch {
    return false;
  }
}

/**
 * True when `url` is an attachment in our bucket under this user's own
 * prefix (attachments/<userId>/<file>), as minted by the upload paths.
 */
export function isOwnAttachmentUrl(url: string, userId: string): boolean {
  if (!isOwnFileUrl(url)) return false;
  const bucket = env("S3_BUCKET")!;
  let segments: string[];
  try {
    segments = new URL(url).pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return false;
  }
  return (
    segments.length === 4 &&
    segments[0] === bucket &&
    segments[1] === "attachments" &&
    segments[2] === userId &&
    /^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(segments[3]!)
  );
}

import "server-only";
import { presignPut, publicUrl, storageConfigured } from "@/lib/storage/s3";
import { nanoid } from "nanoid";

/**
 * Presigned-PUT minting for attachment uploads.
 *
 * Shared by:
 *   - app/api/upload (HTTP, JSON mode) — for the web app's drag-drop
 *     and any non-MCP scripts.
 *   - lib/mcp/tools/uploads.ts (MCP tool `request_attachment_upload`) — the
 *     canonical path for Claude / agents.
 *
 * The presigned URL is short-lived and scoped to one object key and one
 * Content-Type (both are part of the signature). The caller (browser or model)
 * PUTs bytes directly to the file store (files.enwise.app) — bytes never
 * traverse our server, and the storage credentials never leave it. After the
 * PUT succeeds the file is readable at `public_url`.
 */

export const ALLOWED_ATTACHMENT_MIME = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

export const ATTACHMENT_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

// Product cap for invoice attachments (enforced on the multipart path; the
// presigned PUT goes straight to the file store).
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

// 30 minutes. Long enough for a slow upload over a flaky connection, short
// enough that a leaked URL stops being useful before anyone notices.
const PRESIGN_TTL_MS = 30 * 60 * 1000;

export type PresignedUpload = {
  method: "PUT";
  url: string;
  headers: {
    "content-type": string;
  };
  /** Where the file is readable once the PUT has succeeded. */
  public_url: string;
  pathname: string;
  mime_type: string;
  filename: string;
  max_size_bytes: number;
  expires_at: string;
};

export type PresignError =
  | { code: "storage_unavailable"; message: string }
  | { code: "invalid_mime"; message: string }
  | { code: "mint_failed"; message: string };

export type PresignResult =
  | { ok: true; presigned: PresignedUpload }
  | { ok: false; error: PresignError };

export async function presignAttachmentUpload(input: {
  userId: string;
  filename: string;
  mimeType: string;
}): Promise<PresignResult> {
  if (!storageConfigured()) {
    return {
      ok: false,
      error: {
        code: "storage_unavailable",
        message: "Upload storage is not configured on this server.",
      },
    };
  }

  const mimeType = input.mimeType.toLowerCase();
  if (!ALLOWED_ATTACHMENT_MIME.has(mimeType)) {
    return {
      ok: false,
      error: {
        code: "invalid_mime",
        message: `Unsupported mime_type "${input.mimeType}". Allowed: PNG, JPEG, WebP, PDF.`,
      },
    };
  }

  const ext = ATTACHMENT_MIME_EXT[mimeType] ?? "bin";
  const pathname = `attachments/${input.userId}/${nanoid(16)}.${ext}`;
  const validUntil = Date.now() + PRESIGN_TTL_MS;

  let putUrl: string;
  try {
    putUrl = await presignPut(pathname, mimeType, Math.floor(PRESIGN_TTL_MS / 1000));
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "mint_failed",
        message: `Failed to mint upload URL: ${(err as Error).message}`,
      },
    };
  }

  return {
    ok: true,
    presigned: {
      method: "PUT",
      url: putUrl,
      headers: {
        "content-type": mimeType,
      },
      public_url: publicUrl(pathname),
      pathname,
      mime_type: mimeType,
      filename: input.filename,
      max_size_bytes: ATTACHMENT_MAX_BYTES,
      expires_at: new Date(validUntil).toISOString(),
    },
  };
}

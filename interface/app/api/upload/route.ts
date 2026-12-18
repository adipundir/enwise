import { fileTypeFromBuffer } from "file-type";
import { nanoid } from "nanoid";
import type { NextRequest } from "next/server";
import { authenticateMcpRequest } from "@/lib/mcp/auth";
import { putObject, storageConfigured } from "@/lib/storage/s3";
import { RULES, ipSubject, rateLimit, tooManyRequests } from "@/lib/rateLimit";
import {
  ALLOWED_ATTACHMENT_MIME,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MIME_EXT,
  presignAttachmentUpload,
} from "@/lib/uploads/presign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Multipart path: bytes pass through this server. Kept small; larger files
// use the JSON mode's presigned PUT straight to the file store.
const MULTIPART_MAX_BYTES = 4 * 1024 * 1024;
// Whole request body allowance: the file plus multipart framing.
const MULTIPART_BODY_MAX_BYTES = MULTIPART_MAX_BYTES + 64 * 1024;

/** Read a request body, giving up as soon as it exceeds `cap` bytes. */
async function readBodyCapped(request: Request, cap: number): Promise<Uint8Array<ArrayBuffer> | "too_large"> {
  if (!request.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Attachment upload HTTP endpoint.
 *
 * AUDIENCE: web app drag-drop, browser code, and human-run scripts that
 * already hold the user's `env_live_…` API token. **MCP / Claude callers
 * should NOT use this endpoint** — they have no way to obtain the bearer
 * token. Use the `request_attachment_upload` MCP tool instead, which mints
 * the same presigned PUT and returns it through the authenticated MCP
 * channel.
 *
 * Two modes, picked by Content-Type:
 *
 * (1) `multipart/form-data` with `file=@…` — works for files ≤ 4 MB.
 *     curl -X POST https://enwise.app/api/upload \
 *       -H "Authorization: Bearer env_live_…" \
 *       -F "file=@/path/to/receipt.pdf"
 *     → 200 {ok, url, mime_type, size_bytes, filename}
 *
 * (2) `application/json` `{filename, mime_type}` — for files > 4 MB (up to 10 MB).
 *     Returns a presigned PUT URL straight to the file store.
 *     curl -X POST https://enwise.app/api/upload \
 *       -H "Authorization: Bearer env_live_…" \
 *       -H "Content-Type: application/json" \
 *       -d '{"filename":"receipt.pdf","mime_type":"application/pdf"}'
 *     → 200 {ok, next_step: {method:"PUT", url, headers}, url, ...}
 *
 *     Then PUT the bytes:
 *     curl -X PUT "<next_step.url>" \
 *       -H "content-type: application/pdf" \
 *       --data-binary @/path/to/receipt.pdf
 *     Once the PUT returns 200, the top-level `url` is the attachment_url.
 *
 * Both modes:
 *   - Bearer auth (same env_live_… token used for /api/mcp)
 *   - Allowed types: PNG, JPEG, WebP, PDF
 *   - NEVER chunk or split a file.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const ip = ipSubject(request.headers);
  const ipLimit = await rateLimit([{ rule: RULES.uploadIp, subject: ip }]);
  if (!ipLimit.ok) return tooManyRequests(ipLimit);

  const auth = await authenticateMcpRequest(request);
  if (!auth.ok) return auth.response;
  const ctx = auth.ctx;

  const userLimit = await rateLimit([{ rule: RULES.uploadUser, subject: ctx.userId }]);
  if (!userLimit.ok) return tooManyRequests(userLimit);

  if (!storageConfigured()) {
    return json(503, {
      ok: false,
      error: "upload storage is not configured on this server.",
    });
  }

  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.startsWith("application/json")) {
    return handleDirectUpload(request, ctx.userId);
  }
  return handleMultipartUpload(request, ctx.userId);
}

async function handleDirectUpload(
  request: NextRequest,
  userId: string,
): Promise<Response> {
  let body: { filename?: unknown; mime_type?: unknown };
  try {
    body = await request.json();
  } catch {
    return json(400, {
      ok: false,
      error: "JSON body must include {filename, mime_type}.",
    });
  }
  const filename = typeof body.filename === "string" ? body.filename : null;
  const mimeType = typeof body.mime_type === "string" ? body.mime_type : null;
  if (!filename || !mimeType) {
    return json(400, {
      ok: false,
      error: "JSON body must include both `filename` and `mime_type`.",
    });
  }

  const result = await presignAttachmentUpload({ userId, filename, mimeType });
  if (!result.ok) {
    const status =
      result.error.code === "storage_unavailable"
        ? 503
        : result.error.code === "invalid_mime"
          ? 415
          : 500;
    return json(status, { ok: false, error: result.error.message });
  }

  const p = result.presigned;
  return json(200, {
    ok: true,
    next_step: {
      method: p.method,
      url: p.url,
      headers: p.headers,
      instructions:
        "PUT the file bytes to `next_step.url` with exactly these `headers` (Content-Type is part of the signature). When the PUT returns 200, pass the top-level `url` as `attachment_url` when creating / updating an invoice line item.",
    },
    url: p.public_url,
    pathname: p.pathname,
    mime_type: p.mime_type,
    filename: p.filename,
    max_size_bytes: p.max_size_bytes,
    expires_at: p.expires_at,
  });
}

async function handleMultipartUpload(
  request: NextRequest,
  userId: string,
): Promise<Response> {
  // Enforce the size cap BEFORE buffering: reject on Content-Length, and
  // read a body without one through a counting reader that stops at the
  // cap. Only then hand the bytes to the multipart parser.
  const tooLarge = () =>
    json(413, {
      ok: false,
      error: `Request body is over the ${formatBytes(MULTIPART_MAX_BYTES)} multipart cap (use the JSON mode for larger files).`,
      hint:
        `For files larger than ${formatBytes(MULTIPART_MAX_BYTES)}, use the JSON mode (up to ${formatBytes(ATTACHMENT_MAX_BYTES)}). POST application/json {filename, mime_type} to this same endpoint and follow the returned next_step.`,
    });
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MULTIPART_BODY_MAX_BYTES) return tooLarge();
  const raw = await readBodyCapped(request, MULTIPART_BODY_MAX_BYTES);
  if (raw === "too_large") return tooLarge();

  let formData: FormData;
  try {
    formData = await new Response(raw, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    return json(400, {
      ok: false,
      error: "Expected multipart/form-data with a 'file' field.",
      hint: 'curl -X POST -H "Authorization: Bearer …" -F "file=@/path/to/file.pdf" /api/upload',
    });
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return json(400, {
      ok: false,
      error: "Missing 'file' field in form data.",
    });
  }

  if (file.size > MULTIPART_MAX_BYTES) {
    return json(413, {
      ok: false,
      error: `File is ${formatBytes(file.size)}. Multipart cap is ${formatBytes(MULTIPART_MAX_BYTES)} (use the JSON mode for larger files).`,
      hint:
        `For files larger than ${formatBytes(MULTIPART_MAX_BYTES)}, use the JSON mode (up to ${formatBytes(ATTACHMENT_MAX_BYTES)}). POST application/json {filename, mime_type} to this same endpoint and follow the returned next_step.`,
    });
  }

  const buffer = Buffer.from(await file.arrayBuffer());

  // Trust the bytes, not the multipart content-type header — sniff the
  // actual file type and reject anything not in our allow list.
  const sniffed = await fileTypeFromBuffer(buffer);
  if (!sniffed || !ALLOWED_ATTACHMENT_MIME.has(sniffed.mime)) {
    return json(415, {
      ok: false,
      error: "Unsupported file type. Allowed: PNG, JPEG, WebP, PDF.",
    });
  }

  const ext = ATTACHMENT_MIME_EXT[sniffed.mime] ?? "bin";
  const pathname = `attachments/${userId}/${nanoid(16)}.${ext}`;

  let blobUrl: string;
  try {
    blobUrl = await putObject(pathname, buffer, sniffed.mime);
  } catch (err) {
    return json(500, {
      ok: false,
      error: `Upload to storage failed: ${(err as Error).message}`,
    });
  }

  // Try to preserve the original filename for the attachment label later.
  const filename = file.name || pathname.split("/").pop() || `upload.${ext}`;

  return json(200, {
    ok: true,
    url: blobUrl,
    mime_type: sniffed.mime,
    size_bytes: buffer.byteLength,
    filename,
  });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

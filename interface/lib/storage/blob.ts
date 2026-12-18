import { isOwnAttachmentUrl, isOwnFileUrl, putObject, storageConfigured } from "@/lib/storage/s3";
import { fileTypeFromBuffer } from "file-type";
import { nanoid } from "nanoid";
import { checkUrl, safeFetch } from "@/lib/net/safeFetch";

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB (logo)
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

export type LogoInput =
  | { image_url: string }
  | { image_base64: string; mime_type: string };

export type LogoResult =
  | { ok: true; url: string }
  | {
      ok: false;
      code:
        | "logo_too_large"
        | "logo_invalid_mime"
        | "logo_fetch_failed"
        | "logo_storage_unavailable";
      message: string;
      hint?: string;
    };

export async function uploadLogo(params: {
  businessId: string;
  input: LogoInput;
}): Promise<LogoResult> {
  const { input, businessId } = params;
  const hasBlob = storageConfigured();

  if ("image_url" in input) {
    return handleUrl(businessId, input.image_url, hasBlob);
  }
  if (!hasBlob) {
    return {
      ok: false,
      code: "logo_storage_unavailable",
      message:
        "Logo upload via base64 requires file storage, which isn't configured on this server yet.",
      hint: "Use `logo: { image_url: 'https://…' }` instead. pass a public URL and it will be stored verbatim.",
    };
  }
  return handleBase64(businessId, input.image_base64, input.mime_type);
}

async function handleUrl(
  businessId: string,
  url: string,
  hasBlob: boolean,
): Promise<LogoResult> {
  // https only, public addresses only (DNS checked and the IP pinned for
  // the connection), redirects re-checked per hop, size and time capped.
  const checked = checkUrl(url);
  if (!checked.ok) {
    return { ok: false, code: "logo_fetch_failed", message: `image_url refused: ${checked.reason}.` };
  }

  // Fast-path: image already lives in our own file storage.
  // Skip the download + re-upload entirely; just verify it's an image via HEAD.
  if (isTrustedBlobUrl(url)) {
    const head = await safeFetch(url, {
      method: "HEAD",
      maxBytes: MAX_BYTES,
      timeoutMs: 5_000,
      maxRedirects: 0,
    });
    if (head.ok) {
      if (head.status !== 200) {
        return { ok: false, code: "logo_fetch_failed", message: `Blob URL returned HTTP ${head.status}.` };
      }
      if (!head.contentType || !ALLOWED_MIME.has(head.contentType)) return mimeError();
      return { ok: true, url };
    }
    // If the HEAD fails for any reason, fall through to the normal path.
  }

  const res = await safeFetch(url, {
    maxBytes: MAX_BYTES,
    timeoutMs: 15_000,
    maxRedirects: 3,
    accept: "image/png,image/jpeg,image/webp,image/*;q=0.1",
  });
  if (!res.ok) {
    const tooLarge = res.reason.includes("larger than");
    return {
      ok: false,
      code: tooLarge ? "logo_too_large" : "logo_fetch_failed",
      message: tooLarge ? "Image is larger than 2 MB." : `Couldn't fetch the image: ${res.reason}.`,
    };
  }
  if (res.status !== 200) {
    return {
      ok: false,
      code: "logo_fetch_failed",
      message: `Fetching the image returned HTTP ${res.status}.`,
    };
  }

  const mimeCheck = await validateMime(res.body);
  if (!mimeCheck.ok) return mimeCheck.error;

  if (!hasBlob) {
    // Local-dev fallback: trust the source URL (it passed the same checks).
    return { ok: true, url };
  }

  return uploadToBlob(businessId, res.body, mimeCheck.mime);
}

async function handleBase64(
  businessId: string,
  base64: string,
  declaredMime: string,
): Promise<LogoResult> {
  if (!ALLOWED_MIME.has(declaredMime)) {
    return mimeError();
  }
  const clean = base64.replace(/^data:[^;]+;base64,/, "");
  let buffer: Buffer;
  try {
    buffer = Buffer.from(clean, "base64");
  } catch {
    return {
      ok: false,
      code: "logo_invalid_mime",
      message: "image_base64 isn't valid base64.",
    };
  }
  if (buffer.byteLength > MAX_BYTES) {
    return {
      ok: false,
      code: "logo_too_large",
      message: `Decoded image is ${formatBytes(buffer.byteLength)}, max is 2 MB.`,
    };
  }
  const mimeCheck = await validateMime(buffer);
  if (!mimeCheck.ok) return mimeCheck.error;
  // Extra paranoia: claimed mime must match sniffed mime.
  if (mimeCheck.mime !== declaredMime) {
    return {
      ok: false,
      code: "logo_invalid_mime",
      message: `Declared mime_type ${declaredMime} doesn't match actual file contents (${mimeCheck.mime}).`,
    };
  }
  return uploadToBlob(businessId, buffer, mimeCheck.mime);
}

async function validateMime(buffer: Uint8Array): Promise<
  | { ok: true; mime: string }
  | { ok: false; error: Extract<LogoResult, { ok: false }> }
> {
  const sniffed = await fileTypeFromBuffer(buffer);
  if (!sniffed || !ALLOWED_MIME.has(sniffed.mime)) {
    return { ok: false, error: mimeError() };
  }
  return { ok: true, mime: sniffed.mime };
}

async function uploadToBlob(
  businessId: string,
  buffer: Buffer,
  mime: string,
): Promise<LogoResult> {
  const ext = MIME_EXT[mime] ?? "bin";
  const pathname = `logos/${businessId}/${nanoid(16)}.${ext}`;
  try {
    const url = await putObject(pathname, buffer, mime);
    return { ok: true, url };
  } catch (err) {
    return {
      ok: false,
      code: "logo_storage_unavailable",
      message: `Upload to file storage failed: ${(err as Error).message}`,
    };
  }
}

function mimeError(): Extract<LogoResult, { ok: false }> {
  return {
    ok: false,
    code: "logo_invalid_mime",
    message: "Logo must be PNG, JPEG, or WebP.",
    hint: "SVG is not supported in v1. Convert your logo and try again.",
  };
}

// ---------- Line item attachments ----------

export type AttachmentInput = {
  label?: string;
  /** URL returned by POST /api/upload. Must be on our own Blob host. */
  attachment_url: string;
};

export type AttachmentResolved = { label: string; url: string };

export type AttachmentResult =
  | { ok: true; attachment: AttachmentResolved }
  | {
      ok: false;
      code:
        | "attachment_too_large"
        | "attachment_invalid_mime"
        | "attachment_storage_unavailable";
      message: string;
      hint?: string;
    };

/** True for URLs we minted ourselves (our own file bucket). */
function isTrustedBlobUrl(url: string): boolean {
  return isOwnFileUrl(url);
}

/**
 * Validates a pre-uploaded blob URL and packages it as a `LineItemAttachment`.
 * Bytes never enter the model's context — Claude (or any MCP client) curls
 * the file to POST /api/upload, gets back a URL, then passes that URL here.
 * Only enwise's own file storage URLs are accepted (defends against the
 * old URL-passthrough surface where attackers could inject phishing links).
 */
export async function resolveAttachment(params: {
  businessId: string;
  /** Owner of the invoice. Attachments must live under their own
   *  attachments/<userId>/ prefix, so one tenant can't attach (and expose
   *  on a public invoice) another tenant's uploaded file. */
  userId: string;
  input: AttachmentInput;
}): Promise<AttachmentResult> {
  const { input } = params;
  if (!isTrustedBlobUrl(input.attachment_url)) {
    return {
      ok: false,
      code: "attachment_invalid_mime",
      message:
        "attachment_url must be a URL returned by POST /api/upload (only enwise blob hosts accepted).",
      hint: 'Upload the file first: curl -X POST -H "Authorization: Bearer <TOKEN>" -F "file=@/path/to/file.pdf" https://enwise.app/api/upload — then pass the returned `url` as `attachment_url`.',
    };
  }
  if (!isOwnAttachmentUrl(input.attachment_url, params.userId)) {
    return {
      ok: false,
      code: "attachment_invalid_mime",
      message: "attachment_url must be a file you uploaded with this account.",
      hint: "Upload the file with request_attachment_upload and pass the attachment_url it returns.",
    };
  }
  return {
    ok: true,
    attachment: {
      label: input.label?.trim() || "Attachment",
      url: input.attachment_url,
    },
  };
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

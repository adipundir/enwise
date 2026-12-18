import { fileTypeFromBuffer } from "file-type";
import { safeFetch } from "@/lib/net/safeFetch";

/**
 * Turn a business logo URL into something safe to hand to react-pdf.
 *
 * react-pdf's <Image src="https://…"> fetches the URL itself with plain
 * fetch(): any scheme, any host, redirects followed. Logo URLs come from
 * users (business profile and per-invoice display_overrides), and the PDF
 * routes are public, so that was an SSRF into the Docker network and the
 * LAN. We now fetch the bytes ourselves through safeFetch (https only,
 * public addresses only, pinned IP, redirects re-checked, 2 MB / 5 s caps),
 * check they really are PNG or JPEG (the formats react-pdf renders), and
 * pass react-pdf a data: URI, which it decodes without any network access.
 * Anything else renders the PDF without a logo.
 */

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 64;
const PDF_MIME = new Set(["image/png", "image/jpeg"]);

const cache = new Map<string, { at: number; value: string | null }>();

export async function resolvePdfLogo(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;

  // Inline data URIs need no fetch; only accept the formats react-pdf draws.
  if (url.startsWith("data:")) {
    return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(url) &&
      url.length <= MAX_LOGO_BYTES * 1.4
      ? url
      : null;
  }

  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const value = await fetchAsDataUri(url);
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(url, { at: Date.now(), value });
  return value;
}

async function fetchAsDataUri(url: string): Promise<string | null> {
  const res = await safeFetch(url, {
    maxBytes: MAX_LOGO_BYTES,
    timeoutMs: FETCH_TIMEOUT_MS,
    maxRedirects: 3,
    accept: "image/png,image/jpeg",
  });
  if (!res.ok) {
    console.warn(`[pdf] logo skipped: ${res.reason}`);
    return null;
  }
  if (res.status !== 200 || res.body.length === 0) return null;
  const sniffed = await fileTypeFromBuffer(res.body);
  if (!sniffed || !PDF_MIME.has(sniffed.mime)) return null;
  return `data:${sniffed.mime};base64,${res.body.toString("base64")}`;
}

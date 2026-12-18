import { lookup as dnsLookup } from "node:dns";
import https from "node:https";
import net from "node:net";
import type { LookupFunction } from "node:net";
import { isBlockedHostname, isBlockedIp } from "@/lib/net/ip";

/**
 * Fetch a user-supplied URL from the server without SSRF exposure.
 *
 *  - https only, default port only, no credentials in the URL.
 *  - Hostnames like localhost / *.internal / single-label Docker service
 *    names are refused outright.
 *  - DNS is resolved by our own lookup hook, which refuses the request if
 *    ANY resolved address is non-public (lib/net/ip.ts). The socket then
 *    connects to exactly the address that hook returned, so the name can't
 *    re-resolve to an internal address between check and connect (DNS
 *    rebinding). TLS still verifies the certificate against the hostname.
 *  - Redirects are followed manually, up to `maxRedirects`, and every hop
 *    goes through the same checks.
 *  - One overall deadline covers DNS, connect, redirects and the body, and
 *    the body is capped at `maxBytes` (Content-Length checked up front, the
 *    stream aborted as soon as it goes over).
 */

export type SafeFetchOptions = {
  method?: "GET" | "HEAD";
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  accept?: string;
};

export type SafeFetchResult =
  | {
      ok: true;
      status: number;
      contentType: string | null;
      body: Buffer;
      finalUrl: string;
    }
  | { ok: false; reason: string };

class FetchRefused extends Error {}

/** Validate a URL against the policy without fetching it. */
export function checkUrl(raw: string | URL): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = typeof raw === "string" ? new URL(raw) : raw;
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "only https:// URLs are allowed" };
  if (url.username || url.password) return { ok: false, reason: "URLs with credentials are not allowed" };
  if (url.port && url.port !== "443") return { ok: false, reason: "only the default https port is allowed" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) !== 0) {
    if (isBlockedIp(host)) return { ok: false, reason: `host ${host} is not a public address` };
  } else if (isBlockedHostname(host)) {
    return { ok: false, reason: `host ${host} is not a public address` };
  }
  return { ok: true, url };
}

/** dns.lookup wrapper that refuses non-public answers. Handles both the
 *  single-address and `all: true` call shapes net.connect may use. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const list = addresses as { address: string; family: number }[];
    if (list.length === 0) {
      return callback(new FetchRefused(`could not resolve ${hostname}`), "", 0);
    }
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad) {
      return callback(new FetchRefused(`host ${hostname} resolves to a non-public address`), "", 0);
    }
    const wanted = typeof options === "object" ? options.family : undefined;
    const usable = wanted === 4 || wanted === 6 ? list.filter((a) => a.family === wanted) : list;
    if (usable.length === 0) {
      return callback(new FetchRefused(`no usable address for ${hostname}`), "", 0);
    }
    if (typeof options === "object" && options.all) {
      (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, usable);
    } else {
      callback(null, usable[0]!.address, usable[0]!.family);
    }
  });
};

function requestOnce(
  url: URL,
  opts: SafeFetchOptions,
  signal: AbortSignal,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: opts.method ?? "GET",
        lookup: guardedLookup,
        signal,
        headers: {
          accept: opts.accept ?? "*/*",
          "user-agent": "enwise-fetch/1.0",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const isRedirect = status >= 300 && status < 400;
        const declared = Number(res.headers["content-length"] ?? "0");
        if (!isRedirect && declared > opts.maxBytes) {
          res.destroy();
          return reject(new FetchRefused(`response is larger than ${opts.maxBytes} bytes`));
        }
        if (isRedirect || opts.method === "HEAD") {
          res.resume();
          return resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBytes) {
            res.destroy(new FetchRefused(`response is larger than ${opts.maxBytes} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const first = checkUrl(rawUrl);
  if (!first.ok) return first;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    let url = first.url;
    for (let hop = 0; ; hop++) {
      const res = await requestOnce(url, opts, controller.signal);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.location;
        if (typeof location !== "string" || !location) {
          return { ok: false, reason: `HTTP ${res.status} without a Location header` };
        }
        if (hop >= (opts.maxRedirects ?? 3)) return { ok: false, reason: "too many redirects" };
        const next = checkUrl(new URL(location, url));
        if (!next.ok) return { ok: false, reason: `redirect refused: ${next.reason}` };
        url = next.url;
        continue;
      }
      const ct = res.headers["content-type"];
      return {
        ok: true,
        status: res.status,
        contentType: typeof ct === "string" ? ct.split(";")[0]!.trim().toLowerCase() : null,
        body: res.body,
        finalUrl: url.href,
      };
    }
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, reason: `timed out after ${opts.timeoutMs} ms` };
    return { ok: false, reason: (err as Error).message || "request failed" };
  } finally {
    clearTimeout(timer);
  }
}

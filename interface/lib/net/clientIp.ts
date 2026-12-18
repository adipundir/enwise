import net from "node:net";
import { expandIpv6 } from "@/lib/net/ip";

/** Client IP as seen by Cloudflare (the app is only reachable through the
 *  tunnel, which sets CF-Connecting-IP), falling back to proxy headers. */
export function clientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return headers.get("x-real-ip")?.trim() || "unknown";
}

/** Rate-limit subject for an IP: IPv4 as-is, IPv6 bucketed by /64 (one
 *  customer typically gets a whole /64), IPv4-mapped IPv6 as IPv4. */
export function ipBucket(ip: string): string {
  const family = net.isIP(ip);
  if (family === 4) return ip;
  if (family === 6) {
    const words = expandIpv6(ip.split("%")[0]!);
    if (!words) return ip;
    if (words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff) {
      return `${words[6]! >> 8}.${words[6]! & 255}.${words[7]! >> 8}.${words[7]! & 255}`;
    }
    return `${words.slice(0, 4).map((w) => w.toString(16)).join(":")}::/64`;
  }
  return "unknown";
}

export function ipSubject(headers: Headers): string {
  return ipBucket(clientIp(headers));
}

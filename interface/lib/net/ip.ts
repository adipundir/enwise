import net from "node:net";

/**
 * Address policy for outbound fetches of user-supplied URLs (logos). Anything
 * that is not a normal public unicast address is refused: loopback, private
 * (RFC 1918 / ULA), link-local (incl. cloud metadata 169.254.169.254 and
 * fd00:ec2::254), CGNAT 100.64/10 (also the Tailscale range), multicast,
 * reserved and documentation ranges, and IPv6 forms that embed an IPv4
 * address (mapped, compatible, NAT64, 6to4, Teredo) so a private IPv4 can't
 * be smuggled through them.
 */
const blocked = new net.BlockList();

for (const [addr, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT (Tailscale lives here too)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // RFC 1918 (Docker bridges)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // RFC 1918 (home LAN)
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(addr, prefix, "ipv4");
}

for (const [addr, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments (incl. Teredo 2001::/32)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local (incl. fd00:ec2::254 metadata)
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(addr, prefix, "ipv6");
}

/** True when `addr` is not a public unicast IP literal (or not an IP). */
export function isBlockedIp(addr: string): boolean {
  const family = net.isIP(addr);
  if (family === 4) return blocked.check(addr, "ipv4");
  if (family === 6) {
    // Strip a zone id (fe80::1%eth0) before checking.
    const bare = addr.split("%")[0]!;
    const words = expandIpv6(bare);
    if (!words) return true;
    // ::/96 (IPv4-compatible, deprecated) and ::ffff:0:0/96 (IPv4-mapped)
    // embed an IPv4 address. No public host should be reached that way, so
    // refuse both outright. (Not expressed as BlockList subnets: BlockList
    // matches IPv4 lookups against IPv4-mapped IPv6 rules, so a
    // ::ffff:0:0/96 rule would block every IPv4 address.)
    if (words.slice(0, 5).every((w) => w === 0) && (words[5] === 0 || words[5] === 0xffff)) {
      return true;
    }
    return blocked.check(bare, "ipv6");
  }
  return true;
}

/** Expand an IPv6 literal to its eight 16-bit words (null if malformed). */
export function expandIpv6(addr: string): number[] | null {
  let s = addr.toLowerCase();
  // Trailing dotted-quad (::ffff:1.2.3.4) -> two hex words.
  const dotted = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[2]!.split(".").map(Number);
    if (o.length !== 4 || o.some((n) => !(n >= 0 && n <= 255))) return null;
    s = `${dotted[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const parts = [...head, ...Array(fill).fill("0"), ...tail];
  if (parts.length !== 8) return null;
  const words = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : NaN));
  return words.some(Number.isNaN) ? null : words;
}

/** Hostnames refused before any DNS lookup. */
export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    // Single-label names resolve through Docker's embedded DNS / search
    // domains to internal services (minio, db, web).
    (!host.includes(".") && net.isIP(host) === 0)
  );
}

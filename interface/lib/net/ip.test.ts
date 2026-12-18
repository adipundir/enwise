import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlockedHostname, isBlockedIp } from "./ip";
import { checkUrl } from "./safeFetch";

test("blocks private, loopback, link-local, CGNAT and metadata IPv4", () => {
  for (const ip of [
    "127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "100.100.100.200", "100.127.255.255", "0.0.0.0", "224.0.0.1",
    "255.255.255.255", "198.18.0.1",
  ]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("allows public IPv4", () => {
  for (const ip of ["1.1.1.1", "104.16.0.1", "8.8.8.8", "100.128.0.1", "172.32.0.1"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("blocks non-public IPv6 and IPv4-embedding forms", () => {
  for (const ip of [
    "::1", "::", "fe80::1", "fe80::1%eth0", "fd00:ec2::254", "fc00::1", "fec0::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:192.168.1.1", "::ffff:7f00:1", "64:ff9b::a00:1", "2002:c0a8:101::1",
    "2001:0:4136:e378::1", "2001:db8::1", "::127.0.0.1",
  ]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test("allows public IPv6", () => {
  for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:80b::200e"]) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test("blocks internal hostnames", () => {
  for (const h of ["localhost", "minio", "db", "foo.internal", "x.local", "metadata.google.internal", "a.localhost"]) {
    assert.equal(isBlockedHostname(h), true, h);
  }
  assert.equal(isBlockedHostname("files.enwise.app"), false);
});

test("checkUrl enforces https, default port, no credentials, public literal hosts", () => {
  assert.equal(checkUrl("http://example.com/logo.png").ok, false);
  assert.equal(checkUrl("https://example.com:8443/logo.png").ok, false);
  assert.equal(checkUrl("https://user:pw@example.com/logo.png").ok, false);
  assert.equal(checkUrl("https://127.0.0.1/logo.png").ok, false);
  assert.equal(checkUrl("https://[::1]/logo.png").ok, false);
  assert.equal(checkUrl("https://[::ffff:c0a8:101]/x").ok, false);
  assert.equal(checkUrl("https://minio:443/enwise-files/x").ok, false);
  assert.equal(checkUrl("file:///etc/passwd").ok, false);
  assert.equal(checkUrl("https://example.com/logo.png").ok, true);
});

test("rate-limit IP buckets: IPv4 as-is, IPv6 by /64, mapped as IPv4", async () => {
  const { ipBucket, clientIp } = await import("./clientIp");
  assert.equal(ipBucket("203.0.113.9"), "203.0.113.9");
  assert.equal(ipBucket("2001:db8:abcd:12:1:2:3:4"), "2001:db8:abcd:12::/64");
  assert.equal(ipBucket("2001:db8:abcd:12::ffff"), "2001:db8:abcd:12::/64");
  assert.equal(ipBucket("::ffff:198.51.100.7"), "198.51.100.7");
  assert.equal(ipBucket("garbage"), "unknown");
  const h = new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8" });
  assert.equal(clientIp(h), "1.2.3.4");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "5.6.7.8, 10.0.0.1" })), "5.6.7.8");
});

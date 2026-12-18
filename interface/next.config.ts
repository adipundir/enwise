import type { NextConfig } from "next";

// The PDF routes read the Inter .ttf files from `assets/fonts` at render time
// (see lib/pdf/fonts.ts). Those files are not statically imported, so Next's
// tracer can't discover them. List every route that renders a PDF here so the
// fonts get bundled into its serverless function. `*` matches the dynamic
// `[slug]` segment.
const PDF_FONT_INCLUDES = ["./assets/fonts/**"];

// Baseline security headers for every response. No script CSP (Next inline
// scripts, Umami and WalletConnect would need nonces) and no HSTS
// (Cloudflare sets it at the edge). frame-ancestors / X-Frame-Options stop
// other sites from framing the dashboard or sign-in (clickjacking).
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()",
  },
];

const nextConfig: NextConfig = {
  // Self-hosted: a standalone server bundle for the Docker image (Dockerfile).
  output: "standalone",
  // Don't advertise the framework.
  poweredByHeader: false,
  outputFileTracingIncludes: {
    "/i/*/pdf": PDF_FONT_INCLUDES,
    "/i/*/receipt.pdf": PDF_FONT_INCLUDES,
    "/api/mcp": PDF_FONT_INCLUDES,
    "/api/cron/recurring": PDF_FONT_INCLUDES,
    "/api/invoices/*/confirm-payment": PDF_FONT_INCLUDES,
  },
  // Belt and braces next to the page metadata: also covers the invoice PDFs,
  // which have no <head>.
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // RSC / prefetch requests must never be stored by a shared cache: the
      // edge ignores `Vary: rsc`, so a cached RSC response (or the redirect
      // Next sends for a bare `RSC: 1`) would be served for the HTML URL.
      {
        source: "/:path*",
        has: [{ type: "header", key: "rsc" }],
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
      {
        source: "/:path*",
        has: [{ type: "header", key: "next-router-prefetch" }],
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
      { source: "/i/:path*", headers: noindex },
      { source: "/dashboard/:path*", headers: noindex },
      { source: "/dashboard", headers: noindex },
    ];
  },
};

export default nextConfig;

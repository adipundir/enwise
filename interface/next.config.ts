import type { NextConfig } from "next";

// The PDF routes read the Inter .ttf files from `assets/fonts` at render time
// (see lib/pdf/fonts.ts). Those files are not statically imported, so Next's
// tracer can't discover them. List every route that renders a PDF here so the
// fonts get bundled into its serverless function. `*` matches the dynamic
// `[slug]` segment.
const PDF_FONT_INCLUDES = ["./assets/fonts/**"];

const nextConfig: NextConfig = {
  // Self-hosted: a standalone server bundle for the Docker image (Dockerfile).
  output: "standalone",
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
      { source: "/i/:path*", headers: noindex },
      { source: "/dashboard/:path*", headers: noindex },
      { source: "/dashboard", headers: noindex },
    ];
  },
};

export default nextConfig;

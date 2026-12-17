import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // Public invoices (/i/<slug>) are unlisted links, not content; the
      // pages and PDFs also send noindex (page metadata + X-Robots-Tag).
      disallow: ["/dashboard", "/api/", "/i/"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}

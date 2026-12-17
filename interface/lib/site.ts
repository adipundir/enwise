// Canonical public origin for SEO (metadataBase, canonical URLs, sitemap,
// robots, JSON-LD). Deliberately not read from env: these are baked into
// prerendered pages at build time and must always point at production.
export const SITE_URL = "https://enwise.app";
export const SITE_NAME = "enwise";
export const SITE_TITLE = "enwise | invoicing from inside Claude";
export const SITE_DESCRIPTION =
  "An MCP server that runs your entire invoicing business through natural language in Claude. Clients, invoices, emails, PDFs, all by conversation.";

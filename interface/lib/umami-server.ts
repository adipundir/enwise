import { UMAMI_DOMAINS, UMAMI_WEBSITE_ID } from "@/lib/umami";

// Server-side Umami events for things that never happen in a browser:
// invoices are created and sent through MCP (or the recurring cron), and the
// sign-up is only known in the Auth.js callback.
//
// PRIVACY: same rule as the client. Props are low-cardinality labels only
// ("mcp", "github"). Never ids, emails, names, amounts or tokens. The url is a
// fixed path, never a request URL.
//
// Fire-and-forget: never awaited by callers, 2s timeout, errors swallowed.
// Only runs in production builds; UMAMI_SERVER_EVENTS=off disables it.

const COLLECT_URL =
  process.env.UMAMI_COLLECT_URL || "https://stats.enwise.app/api/m";

// Umami drops requests whose User-Agent looks like a bot, so send a plain
// browser UA.
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function enabled(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.UMAMI_SERVER_EVENTS !== "off"
  );
}

export function trackServer(
  name: string,
  data?: Record<string, string | number | boolean>,
  url = "/api/mcp",
): void {
  if (!enabled()) return;
  const body = JSON.stringify({
    type: "event",
    payload: {
      website: UMAMI_WEBSITE_ID,
      hostname: UMAMI_DOMAINS,
      url,
      name,
      data,
      language: "en",
      screen: "0x0",
    },
  });
  void fetch(COLLECT_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body,
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});
}

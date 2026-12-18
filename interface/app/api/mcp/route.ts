import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateMcpRequest } from "@/lib/mcp/auth";
import { createMcpServer } from "@/lib/mcp/server";
import { RULES, ipSubject, rateLimit } from "@/lib/rateLimit";

function mcpRateLimited(retryAfterSec: number): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32029,
        message: `Rate limited. Retry in ${retryAfterSec} seconds.`,
        data: { reason: "rate_limited", retry_after_seconds: retryAfterSec },
      },
      id: null,
    }),
    {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": String(retryAfterSec) },
    },
  );
}

export const runtime = "nodejs";
export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  // Per-IP first (also covers unauthenticated / bad-token traffic), then
  // per-account once we know who it is.
  const ipLimit = await rateLimit([{ rule: RULES.mcpIp, subject: ipSubject(request.headers) }]);
  if (!ipLimit.ok) return mcpRateLimited(ipLimit.retryAfterSec);

  const authResult = await authenticateMcpRequest(request);
  if (!authResult.ok) return authResult.response;

  const userLimit = await rateLimit([{ rule: RULES.mcpUser, subject: authResult.ctx.userId }]);
  if (!userLimit.ok) return mcpRateLimited(userLimit.retryAfterSec);

  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless mode. no cross-request session state. Every call re-authenticates.
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);

  try {
    return await transport.handleRequest(request, {
      authInfo: authResult.authInfo,
    });
  } finally {
    // Best-effort cleanup; transport is per-request so this is important
    // to release any dangling listeners when the response is sent.
    await server.close().catch(() => {});
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;

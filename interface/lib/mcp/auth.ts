import { authInfoForCtx, type EnwiseCtx } from "@/lib/mcp/context";
import { resolveBearer } from "@/lib/tokens";
import { ipSubject } from "@/lib/net/clientIp";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

const BEARER_RE = /^Bearer\s+(.+)$/i;

export async function authenticateMcpRequest(
  request: Request,
): Promise<
  | { ok: true; ctx: EnwiseCtx; authInfo: AuthInfo; rawToken: string }
  | { ok: false; response: Response }
> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(BEARER_RE);
  if (!match) {
    return { ok: false, response: unauthorized("missing_bearer") };
  }
  const rawToken = match[1]!.trim();
  const resolved = await resolveBearer(rawToken);
  if (!resolved) {
    return { ok: false, response: unauthorized("invalid_token") };
  }

  const ctx: EnwiseCtx = { ...resolved, ip: ipSubject(request.headers) };
  return {
    ok: true,
    ctx,
    rawToken,
    authInfo: authInfoForCtx(ctx, rawToken),
  };
}

function unauthorized(code: "missing_bearer" | "invalid_token"): Response {
  const message =
    code === "missing_bearer"
      ? "Missing Authorization: Bearer <token> header"
      : "Invalid, expired or revoked API token. Rotate it on the enwise dashboard.";
  // Point clients (Claude Code, etc.) at our OAuth Protected Resource
  // Metadata document so their reconnect flow doesn't 404 on discovery.
  const baseUrl = process.env.PUBLIC_BASE_URL ?? process.env.AUTH_URL ?? "";
  const resourceMetadata = baseUrl
    ? `${baseUrl.replace(/\/$/, "")}/.well-known/oauth-protected-resource`
    : "/.well-known/oauth-protected-resource";
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32001, message, data: { reason: code } },
      id: null,
    }),
    {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": `Bearer realm="enwise", resource_metadata="${resourceMetadata}"`,
      },
    },
  );
}


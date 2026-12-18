import { z } from "zod";
import { ctxFromAuthInfo } from "@/lib/mcp/context";
import { toolOk, zodToToolError } from "@/lib/mcp/errors";
import { revokeAllTokens, revokeToken } from "@/lib/tokens";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Kill switch for a leaked key from inside the agent. Revoke only: a
 * "rotate" tool would hand a fresh key to whoever is holding the leaked
 * one. New keys are minted on the dashboard (signed-in session).
 */
export function registerApiKeyTools(server: McpServer) {
  const inputShape = {
    scope: z.enum(["this_key", "all_keys"]).default("this_key"),
    confirm: z.literal(true),
  };
  server.registerTool(
    "revoke_api_key",
    {
      title: "Revoke API key",
      description:
        "Immediately revoke the enwise API key this agent is using (scope 'this_key', default) or every key on the account ('all_keys'). Use only when the user explicitly asks to revoke or kill their key, e.g. because it leaked. After this, every tool call with the revoked key fails, including this session's. The user then creates a new key on the enwise dashboard (Rotate key / Create key) and updates their agent config. Requires confirm: true. Tell the user exactly this before calling.",
      inputSchema: inputShape,
    },
    async (args, extra) => {
      const parsed = z.object(inputShape).safeParse(args);
      if (!parsed.success) return zodToToolError(parsed.error);
      const ctx = ctxFromAuthInfo(extra.authInfo);
      if (parsed.data.scope === "all_keys") {
        const n = await revokeAllTokens(ctx.userId);
        return toolOk({ revoked: n, next_step: "Create a new key on the enwise dashboard and update the agent config." });
      }
      await revokeToken({ userId: ctx.userId, tokenId: ctx.tokenId });
      return toolOk({ revoked: 1, next_step: "Create a new key on the enwise dashboard and update the agent config." });
    },
  );
}

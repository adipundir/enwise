import type { ApiKeyInfo } from "@/lib/tokens";

/** ApiKeyInfo with dates as ISO strings, for passing to client components. */
export type SerializedKeyInfo = Omit<ApiKeyInfo, "createdAt" | "lastUsedAt" | "expiresAt"> & {
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

export function serializeKeyInfo(info: ApiKeyInfo | null): SerializedKeyInfo | null {
  if (!info) return null;
  return {
    ...info,
    createdAt: info.createdAt.toISOString(),
    lastUsedAt: info.lastUsedAt?.toISOString() ?? null,
    expiresAt: info.expiresAt?.toISOString() ?? null,
  };
}

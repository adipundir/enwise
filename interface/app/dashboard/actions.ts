"use server";

import { auth } from "@/auth";
import {
  getActiveKeyInfo,
  revealTokenOnce,
  revokeAllTokens,
  rotateToken,
} from "@/lib/tokens";
import { serializeKeyInfo, type SerializedKeyInfo } from "./keyInfo";

/**
 * API key actions for the dashboard. Server actions: Next checks the Origin
 * against the host, and each action re-reads the session, so they only ever
 * act on the signed-in user's own keys. The raw key is only ever returned in
 * the response to the action that minted or revealed it; it is never
 * rendered into the page HTML.
 */

export type KeyActionResult =
  | { ok: true; rawToken: string | null; info: SerializedKeyInfo | null }
  | { ok: false; error: string };

async function sessionUserId(): Promise<string | null> {
  const session = await auth();
  return (session?.user as { id?: string } | undefined)?.id ?? null;
}

/** Show the signup key once. Afterwards only rotation can produce a key. */
export async function revealApiKey(): Promise<KeyActionResult> {
  const userId = await sessionUserId();
  if (!userId) return { ok: false, error: "Not signed in." };
  const raw = await revealTokenOnce(userId);
  const info = serializeKeyInfo(await getActiveKeyInfo(userId));
  if (!raw) return { ok: false, error: "This key can't be shown again. Rotate it to get a new one." };
  return { ok: true, rawToken: raw, info };
}

/** Revoke every key and mint a new one, shown once. */
export async function rotateApiKey(): Promise<KeyActionResult> {
  const userId = await sessionUserId();
  if (!userId) return { ok: false, error: "Not signed in." };
  const { raw, info } = await rotateToken(userId);
  return { ok: true, rawToken: raw, info: serializeKeyInfo(info) };
}

/** Revoke every key without minting a new one. */
export async function revokeApiKeys(): Promise<KeyActionResult> {
  const userId = await sessionUserId();
  if (!userId) return { ok: false, error: "Not signed in." };
  await revokeAllTokens(userId);
  return { ok: true, rawToken: null, info: null };
}

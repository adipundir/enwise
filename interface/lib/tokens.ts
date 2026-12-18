import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import { db } from "@/lib/db";
import { apiTokens } from "@/lib/db/schema";

const BASE62 =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const generateBody = customAlphabet(BASE62, 32);
const TOKEN_PREFIX = "env_live_";

export function generateRawToken(): string {
  return `${TOKEN_PREFIX}${generateBody()}`;
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function tokenPrefix(raw: string): string {
  // First 12 chars of the raw token. stored for UI identification.
  return raw.slice(0, 12);
}

function isValidFormat(raw: string): boolean {
  if (!raw.startsWith(TOKEN_PREFIX)) return false;
  const body = raw.slice(TOKEN_PREFIX.length);
  return body.length === 32 && /^[0-9A-Za-z]+$/.test(body);
}

// ---------- Encrypt-at-rest helpers ----------
//
// We store BOTH a sha256 hash (indexed, used for fast lookup on every API
// request) AND an AES-256-GCM ciphertext of the raw token (used so the
// dashboard can show the user their key on revisit without forcing a rotate).
//
// The ciphertext now only exists until the user reveals the key once
// (revealTokenOnce clears it) and is never stored for keys minted by
// rotation, which are shown once in the rotate response instead. So a
// ciphertext at rest is only ever a not-yet-revealed signup key.
//
// Threat model:
//   - DB leak alone → attacker has nonce + ciphertext but not the key (which
//     lives in the TOKEN_ENC_KEY env var, never written to the DB). They
//     can't decrypt anything. On the self-hosted box the env file and the
//     database share a host, so root on that host can decrypt any
//     still-unrevealed key; keep .env out of unencrypted backups.
//   - Env var leak alone → attacker has the key but no ciphertext to decrypt.
//   - Both leak together → all tokens exposed. This is the inherent ceiling
//     of any encrypt-at-rest scheme; that's why the two stores are kept
//     deliberately independent.
//
// If TOKEN_ENC_KEY isn't configured (e.g., on a pre-rollout deployment), we
// silently skip encryption — the token still works because resolveBearer()
// only needs the hash. Dashboard will fall back to "rotate to view" for any
// row without ciphertext. Once the env var is added, new tokens get encrypted
// going forward.

const ENC_KEY_ALGO = "aes-256-gcm";
const ENC_NONCE_BYTES = 12; // 96-bit nonce, the standard for GCM
const ENC_TAG_BYTES = 16;

function readEncKey(): Buffer | null {
  const raw = process.env.TOKEN_ENC_KEY;
  if (!raw) return null;
  // Accept base64 (preferred). Reject anything that doesn't decode to 32 bytes.
  let key: Buffer;
  try {
    key = Buffer.from(raw, "base64");
  } catch {
    console.warn("[tokens] TOKEN_ENC_KEY is set but not valid base64; ignoring.");
    return null;
  }
  if (key.length !== 32) {
    console.warn(
      `[tokens] TOKEN_ENC_KEY decoded to ${key.length} bytes; expected 32. ` +
        "Generate one with: openssl rand -base64 32",
    );
    return null;
  }
  return key;
}

/**
 * Encrypt the raw token for at-rest storage. Output is a single base64 blob
 * containing nonce(12) || ciphertext || authTag(16). Returns null if no
 * encryption key is configured — caller should treat the row as "no displayable
 * token" and rely on the hash for auth.
 */
export function encryptRawToken(raw: string): string | null {
  const key = readEncKey();
  if (!key) return null;
  const nonce = randomBytes(ENC_NONCE_BYTES);
  const cipher = createCipheriv(ENC_KEY_ALGO, key, nonce);
  const ct = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ct, tag]).toString("base64");
}

/**
 * Decrypt a stored ciphertext blob produced by encryptRawToken. Returns null
 * if the env key is missing, the blob is malformed, or the auth tag doesn't
 * verify (which would indicate tampering or a key mismatch).
 */
export function decryptStoredToken(blobB64: string): string | null {
  const key = readEncKey();
  if (!key) return null;
  let blob: Buffer;
  try {
    blob = Buffer.from(blobB64, "base64");
  } catch {
    return null;
  }
  if (blob.length < ENC_NONCE_BYTES + ENC_TAG_BYTES) return null;
  const nonce = blob.subarray(0, ENC_NONCE_BYTES);
  const tag = blob.subarray(blob.length - ENC_TAG_BYTES);
  const ct = blob.subarray(ENC_NONCE_BYTES, blob.length - ENC_TAG_BYTES);
  try {
    const decipher = createDecipheriv(ENC_KEY_ALGO, key, nonce);
    decipher.setAuthTag(tag);
    return decipher.update(ct, undefined, "utf8") + decipher.final("utf8");
  } catch {
    return null;
  }
}

/**
 * True when a valid TOKEN_ENC_KEY is configured on this server — i.e. newly
 * minted tokens will be encrypted-at-rest and therefore displayable on the
 * dashboard. Callers use this to avoid re-minting a token they still won't be
 * able to show (which would otherwise churn a fresh token on every page load).
 */
export function isEncryptionConfigured(): boolean {
  return readEncKey() !== null;
}

/** New keys expire after a year unless rotated earlier. Keys minted before
 *  expiry existed have expires_at NULL and keep working until rotated. */
export const TOKEN_TTL_DAYS = 365;

export async function createToken(params: {
  createdByUserId: string;
  name: string;
  /** Keep an encrypted copy so the dashboard can reveal it ONCE. Only for
   *  the signup key, which the user hasn't seen yet. */
  retrievable?: boolean;
}) {
  const raw = generateRawToken();
  const [row] = await db
    .insert(apiTokens)
    .values({
      createdByUserId: params.createdByUserId,
      name: params.name,
      tokenHash: hashToken(raw),
      tokenPrefix: tokenPrefix(raw),
      tokenEncrypted: params.retrievable ? encryptRawToken(raw) : null,
      expiresAt: new Date(Date.now() + TOKEN_TTL_DAYS * 86_400_000),
    })
    .returning();
  return { raw, token: row! };
}

export type ApiKeyInfo = {
  tokenId: string;
  tokenPrefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  expired: boolean;
  /** The signup key has not been revealed yet and can be shown once. */
  revealable: boolean;
};

/** The user's current (newest non-revoked) key, without the secret. */
export async function getActiveKeyInfo(userId: string): Promise<ApiKeyInfo | null> {
  const [row] = await db
    .select({
      id: apiTokens.id,
      tokenPrefix: apiTokens.tokenPrefix,
      tokenEncrypted: apiTokens.tokenEncrypted,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
    })
    .from(apiTokens)
    .where(and(eq(apiTokens.createdByUserId, userId), isNull(apiTokens.revokedAt)))
    .orderBy(desc(apiTokens.createdAt))
    .limit(1);
  if (!row) return null;
  return {
    tokenId: row.id,
    tokenPrefix: row.tokenPrefix,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    expired: row.expiresAt !== null && row.expiresAt.getTime() <= Date.now(),
    revealable: row.tokenEncrypted !== null && isEncryptionConfigured(),
  };
}

/**
 * Show the user's current key one time: decrypt it and drop the stored
 * ciphertext in the same transaction, so it can never be shown again.
 * Returns null when there is nothing left to reveal.
 */
export async function revealTokenOnce(userId: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: apiTokens.id, tokenEncrypted: apiTokens.tokenEncrypted })
      .from(apiTokens)
      .where(and(eq(apiTokens.createdByUserId, userId), isNull(apiTokens.revokedAt)))
      .orderBy(desc(apiTokens.createdAt))
      .limit(1)
      .for("update");
    if (!row?.tokenEncrypted) return null;
    const raw = decryptStoredToken(row.tokenEncrypted);
    if (!raw) return null;
    await tx.update(apiTokens).set({ tokenEncrypted: null }).where(eq(apiTokens.id, row.id));
    return raw;
  });
}

/** Revoke every active key of the user. Returns how many were revoked. */
export async function revokeAllTokens(userId: string): Promise<number> {
  const rows = await db
    .update(apiTokens)
    .set({ revokedAt: new Date(), tokenEncrypted: null })
    .where(and(eq(apiTokens.createdByUserId, userId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  return rows.length;
}

/** Revoke all of the user's keys and mint a new one. The raw key is
 *  returned once and not stored retrievably. */
export async function rotateToken(userId: string): Promise<{ raw: string; info: ApiKeyInfo }> {
  await revokeAllTokens(userId);
  const created = await createToken({ createdByUserId: userId, name: "Default" });
  return {
    raw: created.raw,
    info: {
      tokenId: created.token.id,
      tokenPrefix: created.token.tokenPrefix,
      createdAt: created.token.createdAt,
      lastUsedAt: null,
      expiresAt: created.token.expiresAt,
      expired: false,
      revealable: false,
    },
  };
}

export async function revokeToken(params: {
  userId: string;
  tokenId: string;
}) {
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date(), tokenEncrypted: null })
    .where(
      and(
        eq(apiTokens.id, params.tokenId),
        eq(apiTokens.createdByUserId, params.userId),
      ),
    );
}

export async function resolveBearer(raw: string): Promise<{
  userId: string;
  tokenId: string;
} | null> {
  if (!isValidFormat(raw)) return null;
  const hash = hashToken(raw);

  const [row] = await db
    .select({
      id: apiTokens.id,
      createdByUserId: apiTokens.createdByUserId,
      tokenHash: apiTokens.tokenHash,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(
      and(
        eq(apiTokens.tokenHash, hash),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
      ),
    )
    .limit(1);

  if (!row) return null;

  // Defensive: constant-time compare even after indexed lookup.
  const a = Buffer.from(row.tokenHash, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  // Best-effort last_used_at bump; do not block on it.
  void db
    .update(apiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiTokens.id, row.id))
    .catch(() => {});

  return { userId: row.createdByUserId, tokenId: row.id };
}

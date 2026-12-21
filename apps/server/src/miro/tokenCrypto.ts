import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

let ephemeralFallbackKey: string | null = null;

/**
 * Resolves the encryption secret used for Miro OAuth tokens at rest.
 * Falls back to a per-process ephemeral key when FIRO_TOKEN_SECRET is unset
 * (safe for local dev / anonymous cookie sessions; logs a one-time notice).
 */
export function resolveTokenSecret(configured?: string): string {
  if (configured && configured.length > 0) {
    return configured;
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralFallbackKey;
}

const deriveKey = (secret: string): Buffer =>
  crypto.createHash("sha256").update(secret).digest();

/**
 * Encrypts a plaintext token with AES-256-GCM.
 * Output format: `<iv>.<authTag>.<ciphertext>` (base64url segments).
 */
export function encryptToken(plaintext: string, secret: string): string {
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

/**
 * Decrypts a token produced by `encryptToken`. Returns null on tamper or bad key.
 */
export function decryptToken(payload: string, secret: string): string | null {
  try {
    const parts = payload.split(".");
    if (parts.length !== 3) {
      return null;
    }
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const data = Buffer.from(dataB64, "base64url");
    if (iv.length !== IV_LENGTH || tag.length !== 16) {
      return null;
    }
    const key = deriveKey(secret);
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function generateOAuthState(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function verifyOAuthState(
  expected: string | null | undefined,
  actual: string | null | undefined,
): boolean {
  if (!expected || !actual) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

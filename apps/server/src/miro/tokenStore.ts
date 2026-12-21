import {
  decryptToken,
  encryptToken,
  resolveTokenSecret,
} from "./tokenCrypto.js";

import type http from "node:http";
import type { ServerConfig } from "../config.js";
import type { MiroConnectionRecord } from "../db/schema.js";
import type { Storage } from "../db/storage.js";

export const MIRO_SESSION_COOKIE = "firo_miro_session";
export const MIRO_STATE_COOKIE = "firo_miro_oauth_state";
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60; // 7 days
const STATE_MAX_AGE_SEC = 10 * 60; // 10 minutes

export interface MiroTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  miroUserId: string | null;
  miroUserName: string | null;
}

function parseCookies(header: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) {
    return map;
  }
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    map.set(key, decodeURIComponent(value));
  }
  return map;
}

function buildCookie(
  name: string,
  value: string,
  maxAgeSec: number,
  secure: boolean,
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/api/miro",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function readOAuthStateCookie(
  headers: http.IncomingHttpHeaders,
): string | null {
  return parseCookies(headers.cookie).get(MIRO_STATE_COOKIE) ?? null;
}

export function buildOAuthStateCookie(
  state: string,
  config: ServerConfig,
): string {
  return buildCookie(
    MIRO_STATE_COOKIE,
    state,
    STATE_MAX_AGE_SEC,
    config.secureCookies,
  );
}

export function buildClearOAuthStateCookie(config: ServerConfig): string {
  return buildCookie(MIRO_STATE_COOKIE, "", 0, config.secureCookies);
}

export function readMiroTokens(
  storage: Storage,
  config: ServerConfig,
  userId: string | null,
  headers: http.IncomingHttpHeaders,
): MiroTokens | null {
  const secret = resolveTokenSecret(config.miroTokenSecret);

  if (userId) {
    const row = storage.db
      .prepare("SELECT * FROM miro_connections WHERE user_id = ?")
      .get(userId) as MiroConnectionRecord | undefined;
    if (!row) {
      return null;
    }
    const accessToken = decryptToken(row.access_token_enc, secret);
    if (!accessToken) {
      return null;
    }
    const refreshToken = row.refresh_token_enc
      ? decryptToken(row.refresh_token_enc, secret)
      : null;
    return {
      accessToken,
      refreshToken,
      expiresAt: row.expires_at,
      miroUserId: row.miro_user_id,
      miroUserName: row.miro_user_name,
    };
  }

  // Anonymous / local-first fallback: encrypted HttpOnly cookie
  const raw = parseCookies(headers.cookie).get(MIRO_SESSION_COOKIE);
  if (!raw) {
    return null;
  }
  const decrypted = decryptToken(raw, secret);
  if (!decrypted) {
    return null;
  }
  try {
    const parsed = JSON.parse(decrypted) as Partial<MiroTokens>;
    if (!parsed.accessToken || typeof parsed.accessToken !== "string") {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken:
        typeof parsed.refreshToken === "string" ? parsed.refreshToken : null,
      expiresAt:
        typeof parsed.expiresAt === "number" ? parsed.expiresAt : null,
      miroUserId:
        typeof parsed.miroUserId === "string" ? parsed.miroUserId : null,
      miroUserName:
        typeof parsed.miroUserName === "string" ? parsed.miroUserName : null,
    };
  } catch {
    return null;
  }
}

/**
 * Persists encrypted Miro tokens to SQLite (when signed into Firo) or returns
 * a Set-Cookie header string for anonymous/local-first sessions.
 */
export function saveMiroTokens(
  storage: Storage,
  config: ServerConfig,
  userId: string | null,
  tokens: MiroTokens,
): string | null {
  const secret = resolveTokenSecret(config.miroTokenSecret);

  if (userId) {
    storage.db
      .prepare(
        `INSERT INTO miro_connections (
          user_id, miro_user_id, miro_user_name,
          access_token_enc, refresh_token_enc, expires_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          miro_user_id = excluded.miro_user_id,
          miro_user_name = excluded.miro_user_name,
          access_token_enc = excluded.access_token_enc,
          refresh_token_enc = excluded.refresh_token_enc,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        userId,
        tokens.miroUserId,
        tokens.miroUserName,
        encryptToken(tokens.accessToken, secret),
        tokens.refreshToken ? encryptToken(tokens.refreshToken, secret) : null,
        tokens.expiresAt,
        Date.now(),
      );
    return null;
  }

  const encrypted = encryptToken(JSON.stringify(tokens), secret);
  return buildCookie(
    MIRO_SESSION_COOKIE,
    encrypted,
    SESSION_MAX_AGE_SEC,
    config.secureCookies,
  );
}

export function clearMiroTokens(
  storage: Storage,
  config: ServerConfig,
  userId: string | null,
): string {
  if (userId) {
    storage.db
      .prepare("DELETE FROM miro_connections WHERE user_id = ?")
      .run(userId);
  }
  return buildCookie(MIRO_SESSION_COOKIE, "", 0, config.secureCookies);
}

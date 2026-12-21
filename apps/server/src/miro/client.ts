import type { ServerConfig } from "../config.js";

const MIRO_API_BASE = "https://api.miro.com";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB per image
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 200; // Safety bound (200 * 50 = 10,000 items)

export interface MiroTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  user_id?: string | number;
  team_id?: string | number;
}

export interface MiroBoardSummary {
  id: string;
  name: string;
  description?: string;
  modifiedAt?: string;
  viewLink?: string;
}

export interface MiroApiItem {
  id: string;
  type: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MiroDocContent {
  id: string;
  content: string;
  contentType: "markdown" | "html";
}

export interface MiroDownloadedMedia {
  itemId: string;
  mimeType: string;
  base64: string;
}

/**
 * Extracts a Miro board ID from either a full Miro board URL or a raw ID.
 * Examples:
 * - "https://miro.com/app/board/uXjVO123abc=/" -> "uXjVO123abc="
 * - "uXjVO123abc=" -> "uXjVO123abc="
 */
export function extractMiroBoardId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  const urlMatch = trimmed.match(/\/app\/board\/([^/?#]+)/i);
  if (urlMatch?.[1]) {
    return decodeURIComponent(urlMatch[1]);
  }
  if (/^[a-zA-Z0-9_=+-]{6,64}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/**
 * SSRF guard for Miro image downloads: only allow HTTPS requests to
 * documented Miro hosts and signed Miro S3 asset buckets.
 */
export function isAllowedMiroImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return (
      host === "api.miro.com" ||
      host === "miro.com" ||
      host === "mirostatic.com" ||
      host === "miro-cdn.com" ||
      host.endsWith(".miro.com") ||
      host.endsWith(".mirostatic.com") ||
      host.endsWith(".miro-cdn.com") ||
      host.endsWith(".amazonaws.com")
    );
  } catch {
    return false;
  }
}

export class MiroApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "MiroApiError";
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeAuthCode(
  config: ServerConfig,
  code: string,
): Promise<MiroTokenResponse> {
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.miroClientId ?? "",
    client_secret: config.miroClientSecret ?? "",
    code,
    redirect_uri: config.miroRedirectUri ?? "",
  });
  const res = await fetchWithTimeout(`${MIRO_API_BASE}/v1/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new MiroApiError(
      res.status,
      `Miro OAuth token exchange failed (${res.status}): ${detail.slice(
        0,
        200,
      )}`,
    );
  }
  return (await res.json()) as MiroTokenResponse;
}

export async function refreshAccessToken(
  config: ServerConfig,
  refreshToken: string,
): Promise<MiroTokenResponse> {
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.miroClientId ?? "",
    client_secret: config.miroClientSecret ?? "",
    refresh_token: refreshToken,
  });
  const res = await fetchWithTimeout(`${MIRO_API_BASE}/v1/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new MiroApiError(
      res.status,
      `Miro token refresh failed (${res.status}): ${detail.slice(0, 200)}`,
    );
  }
  return (await res.json()) as MiroTokenResponse;
}

async function miroGetJson<T>(accessToken: string, url: string): Promise<T> {
  const res = await fetchWithTimeout(url, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new MiroApiError(
      res.status,
      `Miro API request failed (${res.status}): ${detail.slice(0, 200)}`,
    );
  }
  return (await res.json()) as T;
}

export async function listBoards(
  accessToken: string,
  query?: string,
): Promise<MiroBoardSummary[]> {
  const params = new URLSearchParams({
    limit: "50",
    sort: "last_modified",
  });
  if (query?.trim()) {
    params.set("query", query.trim());
  }
  const data = await miroGetJson<{
    data?: Array<{
      id: string;
      name: string;
      description?: string;
      modifiedAt?: string;
      viewLink?: string;
    }>;
  }>(accessToken, `${MIRO_API_BASE}/v2/boards?${params.toString()}`);

  return (data.data ?? []).map((b) => ({
    id: b.id,
    name: b.name,
    description: b.description,
    modifiedAt: b.modifiedAt,
    viewLink: b.viewLink,
  }));
}

export async function getBoard(
  accessToken: string,
  boardId: string,
): Promise<MiroBoardSummary> {
  const b = await miroGetJson<{
    id: string;
    name: string;
    description?: string;
    modifiedAt?: string;
    viewLink?: string;
  }>(accessToken, `${MIRO_API_BASE}/v2/boards/${encodeURIComponent(boardId)}`);
  return {
    id: b.id,
    name: b.name,
    description: b.description,
    modifiedAt: b.modifiedAt,
    viewLink: b.viewLink,
  };
}

async function fetchPaginated<T>(
  accessToken: string,
  baseUrl: string,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const sep = baseUrl.includes("?") ? "&" : "?";
    const url = cursor
      ? `${baseUrl}${sep}limit=50&cursor=${encodeURIComponent(cursor)}`
      : `${baseUrl}${sep}limit=50`;
    const body = await miroGetJson<{ data?: T[]; cursor?: string }>(
      accessToken,
      url,
    );
    if (Array.isArray(body.data)) {
      all.push(...body.data);
    }
    if (!body.cursor) {
      break;
    }
    cursor = body.cursor;
  }
  return all;
}

export async function fetchAllBoardItems(
  accessToken: string,
  boardId: string,
): Promise<MiroApiItem[]> {
  return fetchPaginated<MiroApiItem>(
    accessToken,
    `${MIRO_API_BASE}/v2/boards/${encodeURIComponent(boardId)}/items`,
  );
}

export async function fetchAllBoardConnectors(
  accessToken: string,
  boardId: string,
): Promise<MiroApiItem[]> {
  return fetchPaginated<MiroApiItem>(
    accessToken,
    `${MIRO_API_BASE}/v2/boards/${encodeURIComponent(boardId)}/connectors`,
  );
}

export async function fetchDocFormat(
  accessToken: string,
  boardId: string,
  itemId: string,
): Promise<MiroDocContent> {
  const body = await miroGetJson<{
    id?: string;
    data?: { content?: string; contentType?: string };
  }>(
    accessToken,
    `${MIRO_API_BASE}/v2/boards/${encodeURIComponent(
      boardId,
    )}/docs/${encodeURIComponent(itemId)}`,
  );
  const contentType = body.data?.contentType === "html" ? "html" : "markdown";
  return {
    id: body.id ?? itemId,
    content: body.data?.content ?? "",
    contentType,
  };
}

export async function downloadImageSafely(
  accessToken: string,
  itemId: string,
  rawUrl: string,
): Promise<MiroDownloadedMedia | null> {
  if (!isAllowedMiroImageUrl(rawUrl)) {
    return null;
  }
  const headers: Record<string, string> = {};
  const host = new URL(rawUrl).hostname.toLowerCase();
  if (host === "api.miro.com") {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  const res = await fetchWithTimeout(rawUrl, { headers });
  if (!res.ok) {
    return null;
  }
  const contentLen = Number(res.headers.get("content-length") ?? "0");
  if (contentLen > MAX_IMAGE_BYTES) {
    return null;
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) {
    return null;
  }
  const mimeType =
    res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
  return {
    itemId,
    mimeType,
    base64: buf.toString("base64"),
  };
}

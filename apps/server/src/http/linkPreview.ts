import dns from "node:dns/promises";
import net from "node:net";

import type http from "node:http";
import type { RateLimiter } from "./rateLimit.js";

const MAX_HTML_BYTES = 512 * 1024; // 512 KB
const FETCH_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const CACHE_MAX_ENTRIES = 500;

export interface LinkPreviewMetadata {
  url: string;
  hostname: string;
  title?: string;
  description?: string;
  faviconUrl?: string;
  previewImageUrl?: string;
}

const previewCache = new Map<
  string,
  { expiresAt: number; data: LinkPreviewMetadata }
>();

/**
 * Returns true if an IPv4/IPv6 address belongs to a private, loopback,
 * link-local, multicast, or cloud-metadata range that must never be fetched.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true; // Link-local & AWS/GCP metadata
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true; // CGNAT
    }
    if (a >= 224) {
      return true; // Multicast / reserved
    }
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") {
      return true;
    }
    if (
      lower.startsWith("fe80:") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd")
    ) {
      return true;
    }
    if (lower.startsWith("ff")) {
      return true;
    }
    // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
    const v4Match = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Match?.[1]) {
      return isPrivateOrReservedIp(v4Match[1]);
    }
    return false;
  }
  return true;
}

export async function validateSafePublicUrl(
  rawUrl: string,
): Promise<URL | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local")) {
    return null;
  }
  if (net.isIP(hostname) !== 0) {
    return isPrivateOrReservedIp(hostname) ? null : parsed;
  }
  try {
    const results = await dns.lookup(hostname, { all: true });
    if (results.length === 0) {
      return null;
    }
    for (const r of results) {
      if (isPrivateOrReservedIp(r.address)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/\s+/g, " ")
    .trim();
}

function matchMetaContent(html: string, keys: string[]): string | undefined {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      "i",
    );
    const m1 = html.match(re1);
    if (m1?.[1]) {
      return decodeEntities(m1[1]);
    }
    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      "i",
    );
    const m2 = html.match(re2);
    if (m2?.[1]) {
      return decodeEntities(m2[1]);
    }
  }
  return undefined;
}

export function extractOpenGraphMetadata(
  html: string,
  pageUrl: URL,
): LinkPreviewMetadata {
  const ogTitle = matchMetaContent(html, ["og:title", "twitter:title"]);
  const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  const title = ogTitle ?? (titleTag ? decodeEntities(titleTag) : undefined);

  const description = matchMetaContent(html, [
    "og:description",
    "twitter:description",
    "description",
  ]);

  const rawImage = matchMetaContent(html, ["og:image", "twitter:image"]);
  let previewImageUrl: string | undefined;
  if (rawImage) {
    try {
      const imgUrl = new URL(rawImage, pageUrl);
      if (imgUrl.protocol === "https:" || imgUrl.protocol === "http:") {
        previewImageUrl = imgUrl.toString();
      }
    } catch {
      // Ignore malformed preview image URLs
    }
  }

  const iconMatch = html.match(
    /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)["']/i,
  )?.[1];
  let faviconUrl: string | undefined;
  if (iconMatch) {
    try {
      const favUrl = new URL(iconMatch, pageUrl);
      if (favUrl.protocol === "https:" || favUrl.protocol === "http:") {
        faviconUrl = favUrl.toString();
      }
    } catch {
      // Ignore malformed favicon URLs
    }
  }
  if (!faviconUrl) {
    faviconUrl = `${pageUrl.origin}/favicon.ico`;
  }

  return {
    url: pageUrl.toString(),
    hostname: pageUrl.hostname.replace(/^www\./, ""),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(faviconUrl ? { faviconUrl } : {}),
    ...(previewImageUrl ? { previewImageUrl } : {}),
  };
}

async function fetchHtmlSafely(startUrl: URL): Promise<{
  finalUrl: URL;
  html: string;
}> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "FiroLinkPreview/1.0 (+https://github.com/firo)",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) {
          throw new Error("Too many redirects");
        }
        const nextUrl = new URL(location, current);
        const safe = await validateSafePublicUrl(nextUrl.toString());
        if (!safe) {
          throw new Error("Redirect target is not allowed");
        }
        current = safe;
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const reader = res.body?.getReader();
      if (!reader) {
        return { finalUrl: current, html: "" };
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < MAX_HTML_BYTES) {
        const { done, value } = await reader.read();
        if (done || !value) {
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
      void reader.cancel().catch(() => {});
      const html = new TextDecoder().decode(
        Buffer.concat(chunks).subarray(0, MAX_HTML_BYTES),
      );
      return { finalUrl: current, html };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Too many redirects");
}

function setCachedPreview(key: string, data: LinkPreviewMetadata): void {
  if (previewCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest) {
      previewCache.delete(oldest);
    }
  }
  previewCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}

export async function handleLinkPreviewRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  searchParams: URLSearchParams,
  rateLimiter: RateLimiter,
  sendJson: (
    res: http.ServerResponse,
    statusCode: number,
    data: unknown,
  ) => void,
  getClientIp: (req: http.IncomingMessage) => string,
): Promise<void> {
  if (!rateLimiter.check(getClientIp(req))) {
    sendJson(res, 429, { error: "Too many requests." });
    return;
  }
  const rawUrl = searchParams.get("url");
  if (!rawUrl) {
    sendJson(res, 400, { error: "Missing url query parameter." });
    return;
  }
  const safeUrl = await validateSafePublicUrl(rawUrl);
  if (!safeUrl) {
    sendJson(res, 400, {
      error: "URL is invalid or points to a disallowed host.",
    });
    return;
  }
  const cacheKey = safeUrl.toString();
  const cached = previewCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    sendJson(res, 200, cached.data);
    return;
  }
  try {
    const { finalUrl, html } = await fetchHtmlSafely(safeUrl);
    const meta = extractOpenGraphMetadata(html, finalUrl);
    setCachedPreview(cacheKey, meta);
    sendJson(res, 200, meta);
  } catch {
    const fallback: LinkPreviewMetadata = {
      url: safeUrl.toString(),
      hostname: safeUrl.hostname.replace(/^www\./, ""),
    };
    sendJson(res, 200, fallback);
  }
}

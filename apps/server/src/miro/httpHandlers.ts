import { isMiroOAuthConfigured } from "../config.js";

import {
  downloadImageSafely,
  exchangeAuthCode,
  extractMiroBoardId,
  fetchAllBoardConnectors,
  fetchAllBoardItems,
  fetchDocFormat,
  getBoard,
  listBoards,
  MiroApiError,
  refreshAccessToken,
  type MiroDownloadedMedia,
} from "./client.js";
import { generateOAuthState, verifyOAuthState } from "./tokenCrypto.js";
import {
  buildClearOAuthStateCookie,
  buildOAuthStateCookie,
  clearMiroTokens,
  readMiroTokens,
  readOAuthStateCookie,
  saveMiroTokens,
  type MiroTokens,
} from "./tokenStore.js";

import type http from "node:http";
import type { ServerConfig } from "../config.js";
import type { UserRecord } from "../db/schema.js";
import type { Storage } from "../db/storage.js";
import type { RateLimiter } from "../http/rateLimit.js";

const MIRO_AUTHORIZE_URL = "https://miro.com/oauth/authorize";
const CONCURRENCY = 6;

interface MiroRouteHelpers {
  storage: Storage;
  config: ServerConfig;
  authRateLimiter: RateLimiter;
  authenticateUser: (req: http.IncomingMessage) => UserRecord | null;
  sendJson: (
    res: http.ServerResponse,
    statusCode: number,
    data: unknown,
    headers?: Record<string, string | string[]>,
  ) => void;
  readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  getClientIp: (req: http.IncomingMessage) => string;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) {
        return;
      }
      results[idx] = await fn(items[idx]);
    }
  };
  const workers = Array.from(
    { length: Math.min(limit, Math.max(1, items.length)) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

function sendPopupResultHtml(
  res: http.ServerResponse,
  ok: boolean,
  message: string,
  cookies: string[],
): void {
  const payload = JSON.stringify({
    type: ok ? "firo-miro-connected" : "firo-miro-error",
    message,
  });
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Firo Miro Connect</title></head><body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:32px;text-align:center;"><h3>${
    ok ? "Miro Connected" : "Connection Failed"
  }</h3><p>${message.replace(
    /[<>]/g,
    "",
  )}</p><script>if(window.opener){window.opener.postMessage(${payload},window.location.origin);window.close();}else{setTimeout(function(){window.location.href="/";},1200);}</script></body></html>`;
  res.writeHead(ok ? 200 : 400, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Set-Cookie": cookies,
  });
  res.end(html);
}

/**
 * Executes a Miro API call with automatic 401 refresh-token retry.
 */
async function withValidToken<T>(
  storage: Storage,
  config: ServerConfig,
  userId: string | null,
  tokens: MiroTokens,
  fn: (accessToken: string) => Promise<T>,
): Promise<{ result: T; setCookie: string | null }> {
  try {
    const result = await fn(tokens.accessToken);
    return { result, setCookie: null };
  } catch (err) {
    if (
      err instanceof MiroApiError &&
      err.status === 401 &&
      tokens.refreshToken &&
      isMiroOAuthConfigured(config)
    ) {
      const refreshed = await refreshAccessToken(config, tokens.refreshToken);
      const nextTokens: MiroTokens = {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? tokens.refreshToken,
        expiresAt: refreshed.expires_in
          ? Date.now() + refreshed.expires_in * 1000
          : null,
        miroUserId: refreshed.user_id
          ? String(refreshed.user_id)
          : tokens.miroUserId,
        miroUserName: tokens.miroUserName,
      };
      const setCookie = saveMiroTokens(storage, config, userId, nextTokens);
      const result = await fn(nextTokens.accessToken);
      return { result, setCookie };
    }
    throw err;
  }
}

export async function handleMiroRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  searchParams: URLSearchParams,
  helpers: MiroRouteHelpers,
): Promise<boolean> {
  if (!pathname.startsWith("/api/miro/")) {
    return false;
  }

  const { storage, config, authRateLimiter, authenticateUser, sendJson } =
    helpers;
  const user = authenticateUser(req);
  const userId = user?.id ?? null;

  if (pathname === "/api/miro/status" && method === "GET") {
    const configured = isMiroOAuthConfigured(config);
    const tokens = configured
      ? readMiroTokens(storage, config, userId, req.headers)
      : null;
    sendJson(res, 200, {
      configured,
      connected: Boolean(tokens),
      user: tokens?.miroUserId
        ? { id: tokens.miroUserId, name: tokens.miroUserName ?? undefined }
        : undefined,
    });
    return true;
  }

  if (pathname === "/api/miro/auth/start" && method === "GET") {
    if (!isMiroOAuthConfigured(config)) {
      sendJson(res, 503, {
        error: "Miro OAuth is not configured on this server.",
      });
      return true;
    }
    const state = generateOAuthState();
    const authorizeUrl = new URL(MIRO_AUTHORIZE_URL);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", config.miroClientId!);
    authorizeUrl.searchParams.set("redirect_uri", config.miroRedirectUri!);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("scope", "boards:read");
    res.writeHead(302, {
      Location: authorizeUrl.toString(),
      "Set-Cookie": buildOAuthStateCookie(state, config),
    });
    res.end();
    return true;
  }

  if (pathname === "/api/miro/auth/callback" && method === "GET") {
    const clearState = buildClearOAuthStateCookie(config);
    if (!isMiroOAuthConfigured(config)) {
      sendPopupResultHtml(res, false, "Miro OAuth is not configured.", [
        clearState,
      ]);
      return true;
    }
    const error = searchParams.get("error");
    if (error) {
      sendPopupResultHtml(res, false, `Authorization denied: ${error}`, [
        clearState,
      ]);
      return true;
    }
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const expectedState = readOAuthStateCookie(req.headers);
    if (!code || !verifyOAuthState(expectedState, state)) {
      sendPopupResultHtml(
        res,
        false,
        "Invalid OAuth state. Please try again.",
        [clearState],
      );
      return true;
    }
    try {
      const tok = await exchangeAuthCode(config, code);
      const tokens: MiroTokens = {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token ?? null,
        expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
        miroUserId: tok.user_id != null ? String(tok.user_id) : null,
        miroUserName: null,
      };
      const sessionCookie = saveMiroTokens(storage, config, userId, tokens);
      const cookies = sessionCookie
        ? [clearState, sessionCookie]
        : [clearState];
      sendPopupResultHtml(
        res,
        true,
        "You can close this window and return to Firo.",
        cookies,
      );
    } catch (err) {
      sendPopupResultHtml(
        res,
        false,
        err instanceof Error ? err.message : "OAuth exchange failed.",
        [clearState],
      );
    }
    return true;
  }

  if (pathname === "/api/miro/auth/disconnect" && method === "POST") {
    const clearCookie = clearMiroTokens(storage, config, userId);
    sendJson(res, 200, { ok: true }, { "Set-Cookie": clearCookie });
    return true;
  }

  if (pathname === "/api/miro/boards" && method === "GET") {
    if (!isMiroOAuthConfigured(config)) {
      sendJson(res, 503, { error: "Miro OAuth is not configured." });
      return true;
    }
    const tokens = readMiroTokens(storage, config, userId, req.headers);
    if (!tokens) {
      sendJson(res, 401, { error: "Not connected to Miro." });
      return true;
    }
    try {
      const query = searchParams.get("q") ?? undefined;
      const { result: boards, setCookie } = await withValidToken(
        storage,
        config,
        userId,
        tokens,
        (tok) => listBoards(tok, query),
      );
      sendJson(
        res,
        200,
        { boards },
        setCookie ? { "Set-Cookie": setCookie } : {},
      );
    } catch (err) {
      const status = err instanceof MiroApiError ? err.status : 502;
      sendJson(res, status, {
        error: err instanceof Error ? err.message : "Failed to list boards.",
      });
    }
    return true;
  }

  if (pathname === "/api/miro/import" && method === "POST") {
    const ip = helpers.getClientIp(req);
    if (!authRateLimiter.check(ip)) {
      sendJson(res, 429, {
        error: "Too many requests. Please try again later.",
      });
      return true;
    }
    if (!isMiroOAuthConfigured(config)) {
      sendJson(res, 503, { error: "Miro OAuth is not configured." });
      return true;
    }
    const tokens = readMiroTokens(storage, config, userId, req.headers);
    if (!tokens) {
      sendJson(res, 401, { error: "Not connected to Miro." });
      return true;
    }
    const body = await helpers.readJsonBody<{ boardIdOrUrl?: string }>(req);
    const boardId = body?.boardIdOrUrl
      ? extractMiroBoardId(body.boardIdOrUrl)
      : null;
    if (!boardId) {
      sendJson(res, 400, {
        error: "Please provide a valid Miro board URL or ID.",
      });
      return true;
    }

    try {
      const { result: payload, setCookie } = await withValidToken(
        storage,
        config,
        userId,
        tokens,
        async (accessToken) => {
          const warnings: string[] = [];
          const [boardMeta, items, connectors] = await Promise.all([
            getBoard(accessToken, boardId),
            fetchAllBoardItems(accessToken, boardId),
            fetchAllBoardConnectors(accessToken, boardId).catch(() => {
              warnings.push("Could not fetch connectors from Miro API.");
              return [];
            }),
          ]);

          // Enrich native Miro Doc (`doc_format`) items with full Markdown/HTML body.
          const docItems = items.filter((it) => it.type === "doc_format");
          await mapWithConcurrency(docItems, CONCURRENCY, async (docItem) => {
            try {
              const doc = await fetchDocFormat(
                accessToken,
                boardId,
                docItem.id,
              );
              docItem.data = {
                ...(docItem.data ?? {}),
                content: doc.content,
                contentType: doc.contentType,
              };
            } catch {
              warnings.push(
                `Could not fetch Miro Doc content (${docItem.id}).`,
              );
            }
          });

          // Download images server-side to avoid browser CORS blocks.
          const imageItems = items.filter((it) => it.type === "image");
          const downloaded = await mapWithConcurrency(
            imageItems,
            CONCURRENCY,
            async (imgItem): Promise<MiroDownloadedMedia | null> => {
              const url = String(
                (
                  imgItem.data as
                    | { imageUrl?: string; url?: string }
                    | undefined
                )?.imageUrl ??
                  (imgItem.data as { url?: string } | undefined)?.url ??
                  "",
              );
              if (!url) {
                return null;
              }
              try {
                return await downloadImageSafely(accessToken, imgItem.id, url);
              } catch {
                warnings.push(`Could not download image (${imgItem.id}).`);
                return null;
              }
            },
          );
          const media = downloaded.filter(
            (m): m is MiroDownloadedMedia => m !== null,
          );

          return {
            boardMeta,
            items: [...items, ...connectors],
            media,
            warnings,
          };
        },
      );

      sendJson(res, 200, payload, setCookie ? { "Set-Cookie": setCookie } : {});
    } catch (err) {
      const status = err instanceof MiroApiError ? err.status : 502;
      sendJson(res, status, {
        error:
          err instanceof Error ? err.message : "Failed to import Miro board.",
      });
    }
    return true;
  }

  sendJson(res, 404, { error: "Miro endpoint not found." });
  return true;
}

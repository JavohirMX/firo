/**
 * Frontend client for "Connect Miro" (1-click OAuth & REST API v2 import).
 * Talks strictly to Firo's own `/api/miro/*` server routes so tokens stay
 * encrypted server-side / in HttpOnly cookies and image downloads bypass CORS.
 */
import type { MiroBoardMeta, MiroItem } from "./types";

export interface MiroOAuthStatus {
  configured: boolean;
  connected: boolean;
  user?: {
    id?: string;
    name?: string;
  };
}

export interface MiroBoardListItem {
  id: string;
  name: string;
  description?: string;
  modifiedAt?: string;
  viewLink?: string;
}

export interface MiroOAuthImportPayload {
  boardMeta: MiroBoardMeta;
  items: MiroItem[];
  mediaFiles: Map<string, Uint8Array>;
  warnings: string[];
}

export async function fetchMiroOAuthStatus(): Promise<MiroOAuthStatus> {
  try {
    const res = await fetch("/api/miro/status", { credentials: "include" });
    if (!res.ok) {
      return { configured: false, connected: false };
    }
    return (await res.json()) as MiroOAuthStatus;
  } catch {
    return { configured: false, connected: false };
  }
}

export async function disconnectMiroOAuth(): Promise<void> {
  await fetch("/api/miro/auth/disconnect", {
    method: "POST",
    credentials: "include",
  });
}

export async function listMiroBoards(
  query?: string,
): Promise<MiroBoardListItem[]> {
  const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  const res = await fetch(`/api/miro/boards${qs}`, { credentials: "include" });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      body.error ?? `Failed to list Miro boards (${res.status}).`,
    );
  }
  const data = (await res.json()) as { boards?: MiroBoardListItem[] };
  return data.boards ?? [];
}

/**
 * Opens Miro OAuth in a centered popup window and resolves when the popup
 * posts `{ type: "firo-miro-connected" }`. Falls back to same-tab redirect
 * if the browser blocks popups.
 */
export function openMiroOAuthPopup(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const width = 560;
    const height = 680;
    const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
    const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
    const popup = window.open(
      "/api/miro/auth/start",
      "firo-miro-oauth",
      `width=${width},height=${height},left=${left},top=${top}`,
    );

    if (!popup) {
      // Popup blocked: navigate current tab cleanly
      window.location.href = "/api/miro/auth/start";
      resolve(false);
      return;
    }

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(pollTimer);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        return;
      }
      const data = event.data as { type?: string; message?: string } | null;
      if (data?.type === "firo-miro-connected") {
        cleanup();
        resolve(true);
      } else if (data?.type === "firo-miro-error") {
        cleanup();
        reject(new Error(data.message ?? "Miro connection failed."));
      }
    };

    const pollTimer = window.setInterval(() => {
      if (popup.closed) {
        cleanup();
        resolve(false);
      }
    }, 500);

    window.addEventListener("message", onMessage);
  });
}

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function mimeToExt(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) {
    return "jpg";
  }
  if (m.includes("svg")) {
    return "svg";
  }
  if (m.includes("webp")) {
    return "webp";
  }
  if (m.includes("gif")) {
    return "gif";
  }
  if (m.includes("heic") || m.includes("heif")) {
    return "heic";
  }
  return "png";
}

export async function importMiroBoardViaOAuth(
  boardIdOrUrl: string,
): Promise<MiroOAuthImportPayload> {
  const res = await fetch("/api/miro/import", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ boardIdOrUrl }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `Miro import failed (${res.status}).`);
  }
  const data = (await res.json()) as {
    boardMeta: MiroBoardMeta;
    items: MiroItem[];
    media: Array<{ itemId: string; mimeType: string; base64: string }>;
    warnings: string[];
  };
  const mediaFiles = new Map<string, Uint8Array>();
  for (const m of data.media ?? []) {
    const ext = mimeToExt(m.mimeType);
    // Key by itemId so convertMiroItemsToFiro matches images directly with 100% accuracy.
    mediaFiles.set(`${m.itemId}.${ext}`, base64ToBytes(m.base64));
  }
  return {
    boardMeta: data.boardMeta,
    items: data.items ?? [],
    mediaFiles,
    warnings: data.warnings ?? [],
  };
}

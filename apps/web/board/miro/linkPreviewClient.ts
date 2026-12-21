/**
 * Client helper for fetching OpenGraph link previews via Firo's SSRF-safe
 * `/api/link-preview` endpoint. Silently returns null if offline or blocked.
 */
export interface LinkPreviewResult {
  url: string;
  hostname: string;
  title?: string;
  description?: string;
  faviconUrl?: string;
  previewImageUrl?: string;
}

export async function fetchLinkPreview(
  url: string,
): Promise<LinkPreviewResult | null> {
  try {
    const res = await fetch(
      `/api/link-preview?url=${encodeURIComponent(url)}`,
      { credentials: "same-origin" },
    );
    if (!res.ok) {
      return null;
    }
    return (await res.json()) as LinkPreviewResult;
  } catch {
    return null;
  }
}

export async function fetchLinkPreviews(
  urls: readonly string[],
  concurrency = 4,
): Promise<Map<string, LinkPreviewResult>> {
  const unique = Array.from(new Set(urls.filter(Boolean)));
  const results = new Map<string, LinkPreviewResult>();
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= unique.length) {
        return;
      }
      const url = unique[idx];
      const preview = await fetchLinkPreview(url);
      if (preview) {
        results.set(url, preview);
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, Math.max(1, unique.length)) },
      () => worker(),
    ),
  );
  return results;
}

import { afterEach, expect, it, vi } from "vitest";

import {
  MIRO_COMPANION_BOOKMARKLET_URL,
  MIRO_COMPANION_CONSOLE_FALLBACK,
  MIRO_COMPANION_EXPORT_SCRIPT,
} from "../miro/companionExport";

afterEach(() => {
  document.getElementById("firo-miro-hud")?.remove();
  vi.restoreAllMocks();
});

it("ships a valid cross-browser IIFE with no top-level await or copy()", () => {
  expect(MIRO_COMPANION_EXPORT_SCRIPT).toBe(MIRO_COMPANION_CONSOLE_FALLBACK);
  expect(MIRO_COMPANION_CONSOLE_FALLBACK.startsWith("(function(){")).toBe(true);
  expect(MIRO_COMPANION_CONSOLE_FALLBACK.endsWith("})();")).toBe(true);
  expect(MIRO_COMPANION_CONSOLE_FALLBACK).not.toMatch(/\bcopy\(/);
  // Synchronous Function constructor fails on top-level await (matches Safari console)
  expect(() => new Function(MIRO_COMPANION_CONSOLE_FALLBACK)).not.toThrow();

  expect(MIRO_COMPANION_BOOKMARKLET_URL.startsWith("javascript:")).toBe(true);
  expect(
    decodeURIComponent(
      MIRO_COMPANION_BOOKMARKLET_URL.slice("javascript:".length),
    ),
  ).toBe(MIRO_COMPANION_CONSOLE_FALLBACK);
});

it("exports envelope with exportIndex, mediaSha256, and downloads JSON", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const items = [
    {
      id: "note-1",
      type: "sticky_note",
      content: "Test note",
      toJSON: () => ({ id: "note-1", type: "sticky_note", content: "Test note" }),
    },
    {
      id: "img-1",
      type: "image",
      toJSON: () => ({ id: "img-1", type: "image" }),
      getFile: async () => ({
        type: "image/png",
        arrayBuffer: async () => bytes,
      }),
    },
    {
      id: "img-bad",
      type: "image",
      toJSON: () => ({ id: "img-bad", type: "image" }),
      getFile: async () => {
        throw new Error("CORS blocked");
      },
    },
  ];

  let capturedBlob: Blob | null = null;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    capturedBlob = blob;
    return "blob:test-export";
  });
  URL.revokeObjectURL = vi.fn();

  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});

  try {
    const run = new Function("miro", MIRO_COMPANION_CONSOLE_FALLBACK);
    run({
      board: {
        getInfo: async () => ({ title: "My Test Board!" }),
        get: async () => items,
      },
    });

    await vi.waitFor(() => {
      expect(clickSpy).toHaveBeenCalledOnce();
    });

    expect(capturedBlob).not.toBeNull();
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob!);
    });
    const envelope = JSON.parse(text);

    expect(envelope.format).toBe("firo-miro-companion");
    expect(envelope.version).toBe(1);
    expect(envelope.boardTitle).toBe("My Test Board!");
    expect(envelope.stats).toEqual({
      totalItems: 3,
      hashedMedia: 1,
      failedMedia: 1,
    });
    expect(envelope.items[0].exportIndex).toBe(0);
    expect(envelope.items[1].exportIndex).toBe(1);
    expect(envelope.items[1].mediaSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(envelope.items[1].mediaMime).toBe("image/png");
    expect(envelope.items[1].mediaSize).toBe(4);
    expect(envelope.items[2].exportIndex).toBe(2);
    expect(envelope.items[2].mediaError).toContain("CORS blocked");
  } finally {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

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
  // eslint-disable-next-line no-new-func
  expect(() => new Function(MIRO_COMPANION_CONSOLE_FALLBACK)).not.toThrow();

  // eslint-disable-next-line no-script-url
  expect(MIRO_COMPANION_BOOKMARKLET_URL.startsWith("javascript:")).toBe(true);
  const encodedBody = MIRO_COMPANION_BOOKMARKLET_URL.slice(
    // eslint-disable-next-line no-script-url
    "javascript:".length,
  );
  expect(encodedBody).not.toContain("#");
  expect(MIRO_COMPANION_BOOKMARKLET_URL.length).toBeLessThan(12000);
  expect(decodeURIComponent(encodedBody)).toBe(MIRO_COMPANION_CONSOLE_FALLBACK);
});

it("exports envelope with exportIndex, mediaSha256, and downloads JSON", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const items = [
    {
      id: "note-1",
      type: "sticky_note",
      content: "Test note",
      toJSON: () => ({
        id: "note-1",
        type: "sticky_note",
        content: "Test note",
      }),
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
    .mockImplementation(function (this: HTMLAnchorElement) {
      downloadedNames.push(this.download);
    });
  const downloadedNames: string[] = [];

  try {
    // eslint-disable-next-line no-new-func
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
    expect(downloadedNames[0]).toBe("My Test Board!.firo.json");
    expect(envelope.stats).toEqual({
      totalItems: 3,
      hashedMedia: 1,
      failedMedia: 1,
      capturedDocs: 0,
      capturedTables: 0,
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

it("captures rendered Docs and Tables from DOM, strips scripts, deduplicates, and downloads .firo.json", async () => {
  const fixture = document.createElement("div");
  fixture.innerHTML = [
    `<div data-widget-id="3458764688904702630">`,
    `  <div class="ProseMirror"><h1>Project Spec</h1><p>Alpha details</p><script>alert(1)</script></div>`,
    `</div>`,
    `<div data-widget-id="3458764688904701584">`,
    `  <table><thead><tr><th>Name</th><th>Status</th></tr></thead><tbody><tr><td>Task A</td><td>Done</td></tr></tbody></table>`,
    `</div>`,
    `<div role="grid"><div role="row"><div role="columnheader">Col 1</div><div role="columnheader">Col 2</div></div><div role="row"><div role="gridcell">V1</div><div role="gridcell">V2</div></div></div>`,
  ].join("");
  document.body.appendChild(fixture);

  const blobs: Blob[] = [];
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return "blob:test-dom-export";
  });
  URL.revokeObjectURL = vi.fn();

  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});

  const readBlob = (b: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(b);
    });

  try {
    // eslint-disable-next-line no-new-func
    const run = new Function("miro", MIRO_COMPANION_CONSOLE_FALLBACK);
    run({
      board: {
        getInfo: async () => ({ title: "Docs Board" }),
        get: async () => [
          {
            id: "3458764688904702630",
            type: "unsupported",
            toJSON: () => ({ id: "3458764688904702630", type: "unsupported" }),
          },
        ],
      },
    });

    await vi.waitFor(() => {
      expect(clickSpy).toHaveBeenCalledOnce();
    });

    const first = JSON.parse(await readBlob(blobs[0]));
    expect(first.stats.capturedDocs).toBe(1);
    expect(first.stats.capturedTables).toBe(2);
    expect(first.capturedDocs[0].widgetId).toBe("3458764688904702630");
    expect(first.capturedDocs[0].title).toBe("Project Spec");
    expect(first.capturedDocs[0].html).not.toContain("<script");
    expect(first.capturedTables[0].widgetId).toBe("3458764688904701584");
    expect(first.capturedTables[0].headerRow).toBe(true);
    expect(first.capturedTables[0].rows).toEqual([
      ["Name", "Status"],
      ["Task A", "Done"],
    ]);
    expect(first.capturedTables[1].headerRow).toBe(true);
    expect(first.capturedTables[1].rows).toEqual([
      ["Col 1", "Col 2"],
      ["V1", "V2"],
    ]);

    // Clicking "Capture open Doc/Table" again does not duplicate existing items,
    // and picks up newly rendered docs.
    const buttons = Array.from(
      document.querySelectorAll("#firo-miro-hud button"),
    ) as HTMLButtonElement[];
    const captureBtn = buttons.find((b) =>
      b.textContent?.includes("Capture open Doc/Table"),
    );
    const dlBtn = buttons.find((b) =>
      b.textContent?.includes("Download .firo.json"),
    );
    expect(captureBtn).toBeDefined();
    expect(dlBtn).toBeDefined();

    const newDoc = document.createElement("div");
    newDoc.innerHTML = `<article role="article"><h2>Added Later</h2><p>Second doc body</p></article>`;
    fixture.appendChild(newDoc);

    captureBtn!.click();
    dlBtn!.click();

    await vi.waitFor(() => {
      expect(blobs.length).toBe(2);
    });

    const second = JSON.parse(await readBlob(blobs[1]));
    expect(second.stats.capturedDocs).toBe(2);
    expect(second.stats.capturedTables).toBe(2);
    expect(second.capturedDocs[1].title).toBe("Added Later");
  } finally {
    fixture.remove();
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

it("shows actionable HUD messages when miro SDK is unavailable", async () => {
  // Off-Miro host
  // eslint-disable-next-line no-new-func
  const run = new Function("miro", "location", MIRO_COMPANION_CONSOLE_FALLBACK);
  run(undefined, { hostname: "example.com" });
  expect(document.getElementById("firo-miro-hud")?.textContent).toContain(
    "Open a Miro board tab",
  );

  // On miro.com before SDK is ready
  run(undefined, { hostname: "miro.com" });
  expect(document.getElementById("firo-miro-hud")?.textContent).toContain(
    "Miro board SDK isn't ready yet",
  );
});

it("handles empty boards and missing clipboard gracefully", async () => {
  // Empty board
  // eslint-disable-next-line no-new-func
  const run = new Function("miro", MIRO_COMPANION_CONSOLE_FALLBACK);
  run({
    board: {
      getInfo: async () => ({ title: "Empty" }),
      get: async () => [],
    },
  });

  await vi.waitFor(() => {
    expect(document.getElementById("firo-miro-hud")?.textContent).toContain(
      "No items found on this board.",
    );
  });

  // Missing clipboard on Copy JSON button
  const origClipboard = navigator.clipboard;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  Object.defineProperty(navigator, "clipboard", {
    value: undefined,
    configurable: true,
  });
  URL.createObjectURL = vi.fn(() => "blob:test-copy");
  URL.revokeObjectURL = vi.fn();
  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});

  try {
    run({
      board: {
        getInfo: async () => ({ title: "Clipboard Test" }),
        get: async () => [
          {
            id: "n1",
            type: "sticky_note",
            toJSON: () => ({ id: "n1", type: "sticky_note" }),
          },
        ],
      },
    });

    await vi.waitFor(() => {
      expect(clickSpy).toHaveBeenCalledOnce();
    });

    const buttons = Array.from(
      document.querySelectorAll("#firo-miro-hud button"),
    ) as HTMLButtonElement[];
    const copyBtn = buttons.find((b) => b.textContent === "Copy JSON");
    expect(copyBtn).toBeDefined();
    copyBtn!.click();

    expect(document.getElementById("firo-miro-hud")?.textContent).toContain(
      "Clipboard unavailable. Use Download .firo.json.",
    );
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      value: origClipboard,
      configurable: true,
    });
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

it("falls back to document.title when miro.board.getInfo() omits title and strips invalid filename chars", async () => {
  const origTitle = document.title;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  document.title = 'Q1 Roadmap: v2/3 "Final" - Miro';
  URL.createObjectURL = vi.fn(() => "blob:test-title");
  URL.revokeObjectURL = vi.fn();

  const downloadedNames: string[] = [];
  const clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      downloadedNames.push(this.download);
    });

  try {
    // eslint-disable-next-line no-new-func
    const run = new Function("miro", MIRO_COMPANION_CONSOLE_FALLBACK);
    run({
      board: {
        getInfo: async () => ({}),
        get: async () => [
          {
            id: "n1",
            type: "sticky_note",
            toJSON: () => ({ id: "n1", type: "sticky_note" }),
          },
        ],
      },
    });

    await vi.waitFor(() => {
      expect(clickSpy).toHaveBeenCalledOnce();
    });

    expect(downloadedNames[0]).toBe("Q1 Roadmap v2 3 Final.firo.json");
  } finally {
    document.title = origTitle;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
});

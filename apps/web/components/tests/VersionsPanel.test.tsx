import "fake-indexeddb/auto";

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clear } from "idb-keyval";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFiroDoc, getAssetBytes } from "@firo/doc";
import { createStickyNote } from "@firo/board/defaults";

import { clearSavedBoard, saveBoardRevision } from "../../board/storage";
import { downloadBoard, exportPackagedBoard } from "../../board/files";
import { VersionsPanel } from "../VersionsPanel";

vi.mock("@firo/doc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@firo/doc")>();
  return {
    ...actual,
    getAssetBytes: vi.fn(),
  };
});

vi.mock("../../board/files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../board/files")>();
  return {
    ...actual,
    downloadBoard: vi.fn(),
    exportPackagedBoard: vi.fn(),
  };
});

const note = (id: string) => createStickyNote({ id, x: 10, y: 20 });

const ensureObjectUrl = () => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:mock"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
};

beforeEach(async () => {
  vi.clearAllMocks();
  ensureObjectUrl();
  await clearSavedBoard();
  await clear();
});

describe("VersionsPanel tombstone display and recovery", () => {
  it("shows live and deleted counts and surfaces Recover deleted elements only when live === 0 && deleted > 0", async () => {
    const liveDoc = createFiroDoc();
    liveDoc.commit([{ kind: "createElement", element: note("live-1") }]);
    await saveBoardRevision(liveDoc, "default", "Normal");

    const deadDoc = createFiroDoc();
    deadDoc.commit([
      { kind: "createElement", element: note("dead-1") },
      { kind: "createElement", element: note("dead-2") },
    ]);
    deadDoc.commit([{ kind: "deleteElements", ids: ["dead-1", "dead-2"] }]);
    await saveBoardRevision(deadDoc, "default", "Tombstoned");

    const targetDoc = createFiroDoc();
    render(<VersionsPanel boardId="default" doc={targetDoc} />);

    await waitFor(() => {
      expect(screen.getByText("1 element")).toBeTruthy();
      expect(screen.getByText("0 live (2 deleted)")).toBeTruthy();
    });

    const recoverBtns = screen.getAllByRole("button", {
      name: /Recover deleted elements/i,
    });
    expect(recoverBtns).toHaveLength(1);

    fireEvent.click(recoverBtns[0]);

    await waitFor(() => {
      expect(targetDoc.read().elements).toHaveLength(2);
      expect(
        targetDoc.read().elements.every((el) => el.isDeleted === false),
      ).toBe(true);
    });
  });

  it("packages image snapshots and falls back to raw JSON with warning when media bytes are missing", async () => {
    const imgDoc = createFiroDoc();
    imgDoc.commit([
      {
        kind: "createElement",
        element: {
          id: "img-1",
          type: "image",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          angle: 0,
          isDeleted: false,
          strokeColor: "#000000",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 1,
          strokeStyle: "solid",
          roughness: 0,
          opacity: 100,
          groupIds: [],
          frameId: null,
          index: "a0",
          roundness: null,
          seed: 1,
          version: 1,
          versionNonce: 1,
          updated: 1,
          locked: false,
          link: null,
          customData: null,
          boundElements: null,
          fileId: "file-hash-1",
          status: "saved",
          scale: [1, 1],
          crop: null,
        } as never,
      },
    ]);
    await saveBoardRevision(imgDoc, "default", "With image");

    vi.mocked(getAssetBytes).mockResolvedValue(null);
    vi.mocked(exportPackagedBoard).mockResolvedValue({
      ok: false,
      reason: "assets-missing-bytes",
      detail: "missing blob",
    });

    render(<VersionsPanel boardId="default" doc={createFiroDoc()} />);

    const downloadBtn = await screen.findByRole("button", {
      name: /Download snapshot/i,
    });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(exportPackagedBoard).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("alert").textContent).toMatch(
        /image bytes were missing/i,
      );
    });

    vi.mocked(exportPackagedBoard).mockResolvedValueOnce({
      ok: true,
      filename: "board.firo",
      bytes: new Uint8Array([1, 2, 3]),
      isZip: true,
    });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(downloadBoard).toHaveBeenCalledTimes(1);
    });
  });
});

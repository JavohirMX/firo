import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MIRO_COMPANION_BOOKMARKLET_URL,
  MIRO_COMPANION_CONSOLE_FALLBACK,
} from "../board/miro/companionExport";
import { MiroImportModal } from "../components/MiroImportModal";

vi.mock("../board/miro/oauthClient", () => ({
  fetchMiroOAuthStatus: vi.fn(async () => ({
    configured: false,
    connected: false,
  })),
  disconnectMiroOAuth: vi.fn(async () => {}),
  importMiroBoardViaOAuth: vi.fn(),
  listMiroBoards: vi.fn(async () => []),
  openMiroOAuthPopup: vi.fn(async () => false),
}));

const encryptedArchive = {
  isEncrypted: true,
  tablesEncrypted: false,
  mediaFiles: new Map<string, Uint8Array>(),
} as const;

describe("MiroImportModal bookmarklet", () => {
  const originalClipboard = navigator.clipboard;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    });
  });

  it("renders the real javascript: bookmarklet href without React 19 blocking it", async () => {
    render(
      <MiroImportModal
        isOpen={true}
        onClose={vi.fn()}
        rtbArchive={encryptedArchive as never}
      />,
    );

    const link = await screen.findByText("Export to Firo");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("draggable")).toBe("true");

    const href = link.getAttribute("href");
    expect(href).toBe(MIRO_COMPANION_BOOKMARKLET_URL);
    expect(href).not.toContain("React has blocked");
    // eslint-disable-next-line no-script-url
    expect(href?.startsWith("javascript:")).toBe(true);
    expect(
      decodeURIComponent(
        // eslint-disable-next-line no-script-url
        href!.slice("javascript:".length),
      ),
    ).toBe(MIRO_COMPANION_CONSOLE_FALLBACK);
  });

  it("prevents navigation and shows drag/copy instructions when clicked directly", async () => {
    render(
      <MiroImportModal
        isOpen={true}
        onClose={vi.fn()}
        rtbArchive={encryptedArchive as never}
      />,
    );

    const link = await screen.findByText("Export to Firo");
    const prevented = !fireEvent.click(link);
    expect(prevented).toBe(true);

    expect(
      await screen.findByText(/Copy bookmarklet URL/i, {
        selector: "p",
      }),
    ).toBeDefined();
  });

  it("copies the bookmarklet URL and shows confirmation feedback", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MiroImportModal
        isOpen={true}
        onClose={vi.fn()}
        rtbArchive={encryptedArchive as never}
      />,
    );

    const copyBtn = await screen.findByRole("button", {
      name: "Copy bookmarklet URL",
    });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(MIRO_COMPANION_BOOKMARKLET_URL);
    });
    expect(
      await screen.findByRole("button", { name: "Copied URL!" }),
    ).toBeDefined();
  });

  it("shows an error banner when copying the bookmarklet URL is blocked", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("Permission denied");
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MiroImportModal
        isOpen={true}
        onClose={vi.fn()}
        rtbArchive={encryptedArchive as never}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Copy bookmarklet URL" }),
    );

    expect(
      await screen.findByText(
        "Could not copy bookmarklet URL to clipboard automatically.",
      ),
    ).toBeDefined();
  });
});

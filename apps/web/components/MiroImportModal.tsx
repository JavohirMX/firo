import React, { useCallback, useEffect, useState } from "react";
import { BoardsIcon, CloseIcon, PlusIcon, RestoreIcon } from "@firo/ui";

import {
  MIRO_COMPANION_BOOKMARKLET_URL,
  MIRO_COMPANION_CONSOLE_FALLBACK,
} from "../board/miro/companionExport";
import {
  disconnectMiroOAuth,
  fetchMiroOAuthStatus,
  importMiroBoardViaOAuth,
  listMiroBoards,
  openMiroOAuthPopup,
  type MiroBoardListItem,
  type MiroOAuthImportPayload,
  type MiroOAuthStatus,
} from "../board/miro/oauthClient";
import { pickBinaryFile } from "../board/files";

import "./MiroImportModal.scss";

import type {
  MiroImportReport,
  MiroItemCounts,
  MiroRtbArchive,
} from "../board/miro";

export interface MiroCompanionOptions {
  allowHeuristicMediaMatch?: boolean;
}

export interface MiroImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  rtbArchive?: MiroRtbArchive | null;
  fileInfo?: {
    name: string;
    sizeBytes?: number;
    format?: string;
  };
  itemCounts?: MiroItemCounts | null;
  importReport?: MiroImportReport | null;
  onCompanionFinish?: (
    jsonText: string,
    options?: MiroCompanionOptions,
  ) => Promise<void> | void;
  onOAuthImport?: (payload: MiroOAuthImportPayload) => Promise<void> | void;
  onInsert?: () => Promise<void> | void;
  onReplace?: () => Promise<void> | void;
  onOpenNew?: () => Promise<void> | void;
}

export const MiroImportModal: React.FC<MiroImportModalProps> = ({
  isOpen,
  onClose,
  rtbArchive,
  fileInfo,
  itemCounts,
  importReport,
  onCompanionFinish,
  onOAuthImport,
  onInsert,
  onReplace,
  onOpenNew,
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedBookmarklet, setCopiedBookmarklet] = useState(false);
  const [pastedJson, setPastedJson] = useState("");
  const [allowHeuristic, setAllowHeuristic] = useState(false);
  const [isDraggingJson, setIsDraggingJson] = useState(false);
  const [bookmarkletHint, setBookmarkletHint] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // OAuth state
  const [oauthStatus, setOauthStatus] = useState<MiroOAuthStatus | null>(null);
  const [boardUrlInput, setBoardUrlInput] = useState("");
  const [boardSearch, setBoardSearch] = useState("");
  const [boards, setBoards] = useState<MiroBoardListItem[]>([]);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [oauthStatusText, setOauthStatusText] = useState<string | null>(null);

  const loadBoards = useCallback(async (query?: string) => {
    setLoadingBoards(true);
    try {
      const list = await listMiroBoards(query);
      setBoards(list);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not load Miro boards.",
      );
    } finally {
      setLoadingBoards(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let cancelled = false;
    void fetchMiroOAuthStatus().then((status) => {
      if (cancelled) {
        return;
      }
      setOauthStatus(status);
      if (status.configured && status.connected) {
        void loadBoards();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, loadBoards]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const bookmarkletRef = useCallback((el: HTMLAnchorElement | null) => {
    if (el) {
      // Bypass React 19's javascript: URL sanitization on JSX href props.
      el.setAttribute("href", MIRO_COMPANION_BOOKMARKLET_URL);
    }
  }, []);

  if (!isOpen) {
    return null;
  }

  const isEncryptedRtb = Boolean(rtbArchive?.isEncrypted);
  const boardName =
    rtbArchive?.board?.name || fileInfo?.name || "Imported Miro Board";
  const showOAuthPrimary = Boolean(oauthStatus?.configured && onOAuthImport);

  const handleConnectMiro = async () => {
    setErrorMsg(null);
    setOauthStatusText("Waiting for Miro authorization...");
    try {
      const connected = await openMiroOAuthPopup();
      if (connected) {
        const status = await fetchMiroOAuthStatus();
        setOauthStatus(status);
        setOauthStatusText(null);
        if (status.connected) {
          await loadBoards();
        }
      } else {
        setOauthStatusText(null);
      }
    } catch (err) {
      setOauthStatusText(null);
      setErrorMsg(
        err instanceof Error ? err.message : "Could not connect to Miro.",
      );
    }
  };

  const handleDisconnectMiro = async () => {
    await disconnectMiroOAuth();
    setOauthStatus((prev) =>
      prev ? { ...prev, connected: false, user: undefined } : prev,
    );
    setBoards([]);
  };

  const handleImportViaOAuth = async (boardIdOrUrl: string) => {
    if (!boardIdOrUrl.trim() || !onOAuthImport) {
      setErrorMsg("Please enter a Miro board URL or select a board below.");
      return;
    }
    setErrorMsg(null);
    setIsProcessing(true);
    setOauthStatusText("Fetching board items, Miro Docs, and images...");
    try {
      const payload = await importMiroBoardViaOAuth(boardIdOrUrl.trim());
      await onOAuthImport(payload);
      setOauthStatusText(null);
      onClose();
    } catch (err) {
      setOauthStatusText(null);
      setErrorMsg(
        err instanceof Error ? err.message : "Miro OAuth import failed.",
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCopyBookmarkletUrl = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(MIRO_COMPANION_BOOKMARKLET_URL).then(
        () => {
          setCopiedBookmarklet(true);
          setTimeout(() => setCopiedBookmarklet(false), 2500);
        },
        () => {
          setErrorMsg(
            "Could not copy bookmarklet URL to clipboard automatically.",
          );
        },
      );
    } else {
      setErrorMsg("Clipboard is unavailable in this browser.");
    }
  };

  const handleCopyScript = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(MIRO_COMPANION_CONSOLE_FALLBACK).then(
        () => {
          setCopiedCmd(true);
          setTimeout(() => setCopiedCmd(false), 2500);
        },
        () => {
          setErrorMsg("Could not copy script to clipboard automatically.");
        },
      );
    }
  };

  const handleProcessCompanionText = async (text: string) => {
    if (!text.trim()) {
      setErrorMsg("Please provide the exported Miro JSON file.");
      return;
    }
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      if (onCompanionFinish) {
        await onCompanionFinish(text, {
          allowHeuristicMediaMatch: allowHeuristic,
        });
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to process companion JSON.",
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard?.readText?.();
      const trimmed = text?.trim() ?? "";
      if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
        setErrorMsg(
          "Clipboard does not contain a Miro export JSON. Use the bookmarklet to download the file, or copy it from the export card.",
        );
        return;
      }
      await handleProcessCompanionText(text!);
    } catch {
      setErrorMsg(
        "Clipboard read was blocked by your browser. Drop the downloaded .json file above or paste it below.",
      );
    }
  };

  const handlePickFile = async () => {
    const picked = await pickBinaryFile(".json,application/json");
    if (!picked) {
      return;
    }
    const text = new TextDecoder().decode(picked.bytes);
    await handleProcessCompanionText(text);
  };

  const handleDropJson = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingJson(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) {
      return;
    }
    const text = await file.text();
    await handleProcessCompanionText(text);
  };

  const filteredBoards = boardSearch.trim()
    ? boards.filter((b) =>
        b.name.toLowerCase().includes(boardSearch.trim().toLowerCase()),
      )
    : boards;

  const renderBookmarkletFlow = () => (
    <>
      {rtbArchive && (
        <div className="firo-miro-modal__banner-success">
          <strong>Extracted {rtbArchive.mediaFiles.size} media assets</strong>{" "}
          from the <code>.rtb</code> archive.
          {rtbArchive.tablesEncrypted && (
            <>
              {" "}
              Both <code>canvas.json</code> and <code>tables.json</code> are
              encrypted (v{rtbArchive.encryptionVersion ?? "1.1"}).
            </>
          )}
        </div>
      )}

      <div className="firo-miro-modal__step">
        <span className="firo-miro-modal__step-title">
          1. One-click export from your Miro board
        </span>
        <p className="firo-miro-modal__step-desc">
          Drag this button to your browser&apos;s bookmarks bar (works in
          Chrome, Safari, Firefox, and Edge). Then open your Miro board and
          click the bookmark to download <code>*.firo.json</code> with exact
          media hashes and any rendered Docs/Tables. For unopened Docs or
          Tables, open them and click <strong>Capture open Doc/Table</strong> in
          the floating HUD before downloading again.
        </p>
        <div className="firo-miro-modal__bookmarklet-row">
          {/* eslint-disable-next-line jsx-a11y/anchor-is-valid -- href is attached via bookmarkletRef to bypass React 19's javascript: URL sanitizer */}
          <a
            ref={bookmarkletRef}
            draggable={true}
            className="firo-miro-modal__bookmarklet-btn"
            title="Drag to your bookmarks bar"
            onClick={(e) => {
              e.preventDefault();
              setBookmarkletHint(
                "Drag this button up to your bookmarks bar, or click Copy bookmarklet URL and paste it into a new bookmark.",
              );
            }}
          >
            Export to Firo
          </a>
          <button
            type="button"
            className="firo-miro-modal__secondary-btn"
            onClick={handleCopyBookmarkletUrl}
          >
            {copiedBookmarklet ? "Copied URL!" : "Copy bookmarklet URL"}
          </button>
          <span className="firo-miro-modal__bookmarklet-hint">
            Drag to bookmarks bar or copy URL
          </span>
        </div>
        {bookmarkletHint && (
          <p className="firo-miro-modal__inline-note">{bookmarkletHint}</p>
        )}

        <details className="firo-miro-modal__details">
          <summary className="firo-miro-modal__details-summary">
            Prefer DevTools Console instead?
          </summary>
          <p className="firo-miro-modal__step-desc">
            Open Developer Tools on your Miro board tab &rarr;{" "}
            <strong>Console</strong>, paste the cross-browser snippet, and press
            Enter. It downloads the same <code>.json</code> file automatically.
          </p>
          <div className="firo-miro-modal__action-row">
            <button
              type="button"
              className="firo-miro-modal__secondary-btn"
              onClick={handleCopyScript}
            >
              {copiedCmd ? "Copied!" : "Copy cross-browser script"}
            </button>
          </div>
        </details>
      </div>

      <div className="firo-miro-modal__step">
        <span className="firo-miro-modal__step-title">
          2. Drop the downloaded JSON file
        </span>
        <div
          className={`firo-miro-modal__dropzone ${
            isDraggingJson ? "firo-miro-modal__dropzone--active" : ""
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingJson(true);
          }}
          onDragLeave={() => setIsDraggingJson(false)}
          onDrop={handleDropJson}
        >
          <p className="firo-miro-modal__dropzone-text">
            {isProcessing
              ? "Processing Miro export..."
              : "Drag & drop your *.firo.json file here (also accepts legacy *-firo-miro.json)"}
          </p>
          <div className="firo-miro-modal__action-row">
            <button
              type="button"
              className="firo-miro-modal__primary-btn"
              disabled={isProcessing}
              onClick={handlePickFile}
            >
              {isProcessing ? "Processing..." : "Choose .json File"}
            </button>
            <button
              type="button"
              className="firo-miro-modal__secondary-btn"
              disabled={isProcessing}
              onClick={handlePasteClipboard}
            >
              Paste from Clipboard
            </button>
          </div>
        </div>

        <details className="firo-miro-modal__details">
          <summary className="firo-miro-modal__details-summary">
            Advanced options &amp; manual paste
          </summary>
          <label className="firo-miro-modal__checkbox-row">
            <input
              type="checkbox"
              checked={allowHeuristic}
              onChange={(e) => setAllowHeuristic(e.target.checked)}
            />
            <span>
              Allow approximate image matching (aspect-ratio fallback for older
              exports without SHA-256 hashes; may swap similar images)
            </span>
          </label>
          <textarea
            className="firo-miro-modal__textarea"
            placeholder="Or paste exported Miro JSON directly here..."
            value={pastedJson}
            onChange={(e) => setPastedJson(e.target.value)}
          />
          {pastedJson.trim() && (
            <button
              type="button"
              className="firo-miro-modal__primary-btn"
              style={{ marginTop: 6 }}
              disabled={isProcessing}
              onClick={() => handleProcessCompanionText(pastedJson)}
            >
              {isProcessing ? "Processing..." : "Process Pasted JSON"}
            </button>
          )}
        </details>
      </div>
    </>
  );

  return (
    <div
      className="firo-miro-modal-overlay"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="firo-miro-modal"
        role="dialog"
        aria-label="Miro Import"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="firo-miro-modal__header">
          <div className="firo-miro-modal__title-group">
            <h2 className="firo-miro-modal__title">
              <span>{boardName}</span>
              <span className="firo-miro-modal__miro-badge">Miro Import</span>
            </h2>
            <p className="firo-miro-modal__subtitle">
              {showOAuthPrimary
                ? "Connect your Miro account for 1-click import including full Miro Docs and images."
                : isEncryptedRtb
                ? "Encrypted Miro backup detected. Pair it with a 1-click export from your Miro tab for exact images and layout."
                : "Choose how to integrate the imported Miro content."}
            </p>
          </div>
          <button
            type="button"
            className="firo-miro-modal__close"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="firo-miro-modal__body">
          {errorMsg && (
            <div className="firo-miro-modal__banner-error">{errorMsg}</div>
          )}

          {oauthStatusText && (
            <div className="firo-miro-modal__banner-info">
              {oauthStatusText}
            </div>
          )}

          {/* Optional post-import report summary */}
          {importReport && (
            <div className="firo-miro-modal__report">
              <div className="firo-miro-modal__report-title">Import Report</div>
              <div className="firo-miro-modal__badges-grid">
                <span className="firo-miro-modal__badge-pill">
                  Media matched (SHA-256): {importReport.mediaMatchedByHash}
                </span>
                {importReport.mediaMatchedByIdOrName > 0 && (
                  <span className="firo-miro-modal__badge-pill">
                    Matched by ID/name: {importReport.mediaMatchedByIdOrName}
                  </span>
                )}
                {importReport.mediaMatchedByHeuristic > 0 && (
                  <span className="firo-miro-modal__badge-pill">
                    Approximate match: {importReport.mediaMatchedByHeuristic}
                  </span>
                )}
                {(importReport.docsImported ?? 0) > 0 && (
                  <span className="firo-miro-modal__badge-pill">
                    Miro Docs imported: {importReport.docsImported}
                  </span>
                )}
                {importReport.mediaUnmatched > 0 && (
                  <span className="firo-miro-modal__badge-pill firo-miro-modal__badge-pill--warn">
                    Unmatched placeholders: {importReport.mediaUnmatched}
                  </span>
                )}
                {importReport.heicConverted > 0 && (
                  <span className="firo-miro-modal__badge-pill">
                    HEIC converted: {importReport.heicConverted}
                  </span>
                )}
                {importReport.heicUnsupported > 0 && (
                  <span className="firo-miro-modal__badge-pill firo-miro-modal__badge-pill--warn">
                    HEIC unsupported: {importReport.heicUnsupported}
                  </span>
                )}
                {importReport.documentPlaceholders > 0 && (
                  <span className="firo-miro-modal__badge-pill">
                    PDF placeholders: {importReport.documentPlaceholders}
                  </span>
                )}
              </div>
              {importReport.usedLegacyArrayFormat && (
                <p className="firo-miro-modal__report-note">
                  This JSON came from an older export without media SHA-256
                  hashes. Re-export using the bookmarklet below for exact image
                  matching.
                </p>
              )}
            </div>
          )}

          {/* Primary OAuth Flow when configured */}
          {showOAuthPrimary && (
            <div className="firo-miro-modal__oauth-card">
              {!oauthStatus?.connected ? (
                <div className="firo-miro-modal__oauth-connect">
                  <p className="firo-miro-modal__step-desc">
                    Sign in once with Miro to import boards, images, and full{" "}
                    <strong>Miro Docs</strong> directly — works in Chrome,
                    Safari, Firefox, and Edge.
                  </p>
                  <button
                    type="button"
                    className="firo-miro-modal__primary-btn"
                    disabled={isProcessing}
                    onClick={handleConnectMiro}
                  >
                    Connect Miro
                  </button>
                </div>
              ) : (
                <div className="firo-miro-modal__oauth-connected">
                  <div className="firo-miro-modal__oauth-status-row">
                    <span className="firo-miro-modal__banner-success-inline">
                      Connected to Miro
                      {oauthStatus.user?.name
                        ? ` (${oauthStatus.user.name})`
                        : ""}
                    </span>
                    <button
                      type="button"
                      className="firo-miro-modal__link-btn"
                      onClick={handleDisconnectMiro}
                    >
                      Disconnect
                    </button>
                  </div>

                  <div className="firo-miro-modal__url-row">
                    <input
                      type="text"
                      className="firo-miro-modal__input"
                      placeholder="Paste Miro board URL or ID..."
                      value={boardUrlInput}
                      onChange={(e) => setBoardUrlInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="firo-miro-modal__primary-btn firo-miro-modal__primary-btn--compact"
                      disabled={isProcessing || !boardUrlInput.trim()}
                      onClick={() => handleImportViaOAuth(boardUrlInput)}
                    >
                      {isProcessing ? "Importing..." : "Import"}
                    </button>
                  </div>

                  <div className="firo-miro-modal__board-picker">
                    <input
                      type="text"
                      className="firo-miro-modal__input"
                      placeholder="Search your Miro boards..."
                      value={boardSearch}
                      onChange={(e) => setBoardSearch(e.target.value)}
                    />
                    <div className="firo-miro-modal__board-list">
                      {loadingBoards ? (
                        <div className="firo-miro-modal__board-empty">
                          Loading boards...
                        </div>
                      ) : filteredBoards.length === 0 ? (
                        <div className="firo-miro-modal__board-empty">
                          No boards found. Paste a board URL above.
                        </div>
                      ) : (
                        filteredBoards.map((board) => (
                          <button
                            key={board.id}
                            type="button"
                            className="firo-miro-modal__board-row"
                            disabled={isProcessing}
                            onClick={() => handleImportViaOAuth(board.id)}
                          >
                            <span className="firo-miro-modal__board-name">
                              {board.name}
                            </span>
                            {board.modifiedAt && (
                              <span className="firo-miro-modal__board-date">
                                {new Date(
                                  board.modifiedAt,
                                ).toLocaleDateString()}
                              </span>
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Mode 1: KMS Encrypted RTB helper (primary when OAuth unconfigured, collapsible otherwise) */}
          {isEncryptedRtb &&
            (showOAuthPrimary ? (
              <details className="firo-miro-modal__details">
                <summary className="firo-miro-modal__details-summary">
                  Offline / .rtb Backup Import
                </summary>
                <div className="firo-miro-modal__fallback-body">
                  {renderBookmarkletFlow()}
                </div>
              </details>
            ) : (
              renderBookmarkletFlow()
            ))}

          {/* Mode 2: Breakdown & Destination choices */}
          {!isEncryptedRtb && (
            <>
              {itemCounts && (
                <div className="firo-miro-modal__breakdown">
                  <span className="firo-miro-modal__breakdown-title">
                    Detected Miro Elements ({itemCounts.total})
                  </span>
                  <div className="firo-miro-modal__badges-grid">
                    {itemCounts.stickyNotes > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.stickyNotes} Sticky Notes
                      </span>
                    )}
                    {itemCounts.shapes > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.shapes} Shapes
                      </span>
                    )}
                    {itemCounts.tables > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.tables} Tables
                      </span>
                    )}
                    {itemCounts.cards > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.cards} Cards
                      </span>
                    )}
                    {itemCounts.codeBlocks > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.codeBlocks} Code Blocks
                      </span>
                    )}
                    {itemCounts.drawings > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.drawings} Drawings
                      </span>
                    )}
                    {itemCounts.connectors > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.connectors} Connectors
                      </span>
                    )}
                    {itemCounts.images > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.images} Images
                      </span>
                    )}
                    {itemCounts.frames > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        {itemCounts.frames} Frames
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="firo-miro-modal__options">
                {onOpenNew && (
                  <div
                    className="firo-miro-modal__option-card firo-miro-modal__option-card--recommended"
                    onClick={async () => {
                      await onOpenNew();
                      onClose();
                    }}
                  >
                    <div className="firo-miro-modal__option-icon firo-miro-modal__option-icon--new">
                      <BoardsIcon size={20} />
                    </div>
                    <div className="firo-miro-modal__option-body">
                      <div className="firo-miro-modal__option-title-row">
                        <span className="firo-miro-modal__option-title">
                          Open as new board
                        </span>
                        <span className="firo-miro-modal__option-rec-badge">
                          Recommended
                        </span>
                      </div>
                      <p className="firo-miro-modal__option-desc">
                        Create a dedicated board for this Miro export,
                        preserving the complete canvas layout and coordinates.
                      </p>
                    </div>
                  </div>
                )}

                {onInsert && (
                  <div
                    className="firo-miro-modal__option-card"
                    onClick={async () => {
                      await onInsert();
                      onClose();
                    }}
                  >
                    <div className="firo-miro-modal__option-icon firo-miro-modal__option-icon--insert">
                      <PlusIcon size={20} />
                    </div>
                    <div className="firo-miro-modal__option-body">
                      <span className="firo-miro-modal__option-title">
                        Insert onto current board
                      </span>
                      <p className="firo-miro-modal__option-desc">
                        Add the imported elements into your current canvas. IDs
                        and connector bindings are automatically remapped.
                      </p>
                    </div>
                  </div>
                )}

                {onReplace && (
                  <div
                    className="firo-miro-modal__option-card"
                    onClick={async () => {
                      await onReplace();
                      onClose();
                    }}
                  >
                    <div className="firo-miro-modal__option-icon firo-miro-modal__option-icon--replace">
                      <RestoreIcon size={20} />
                    </div>
                    <div className="firo-miro-modal__option-body">
                      <span className="firo-miro-modal__option-title">
                        Replace current board content
                      </span>
                      <p className="firo-miro-modal__option-desc">
                        Clear all existing elements and replace the canvas with
                        this Miro board.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="firo-miro-modal__footer">
          <button
            type="button"
            className="firo-miro-modal__cancel-btn"
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

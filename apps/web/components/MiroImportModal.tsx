import React, { useEffect, useState } from "react";
import { BoardsIcon, CloseIcon, PlusIcon, RestoreIcon } from "@firo/ui";

import { MIRO_COMPANION_EXPORT_SCRIPT } from "../board/miro/companionExport";
import { pickBinaryFile } from "../board/files";

import "./MiroImportModal.scss";

import type { MiroItemCounts, MiroRtbArchive } from "../board/miro";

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
  onCompanionFinish?: (jsonText: string) => Promise<void> | void;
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
  onCompanionFinish,
  onInsert,
  onReplace,
  onOpenNew,
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [pastedJson, setPastedJson] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const isEncryptedRtb = Boolean(rtbArchive?.isEncrypted);
  const boardName =
    rtbArchive?.board?.name || fileInfo?.name || "Imported Miro Board";

  const handleCopyScript = () => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(MIRO_COMPANION_EXPORT_SCRIPT).then(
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
      setErrorMsg("Please provide Miro items JSON.");
      return;
    }
    setErrorMsg(null);
    setIsProcessing(true);
    try {
      if (onCompanionFinish) {
        await onCompanionFinish(text);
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
      if (!text || !text.trim().startsWith("[")) {
        setErrorMsg(
          "Clipboard does not contain valid Miro items JSON. Please run the script in your Miro console first.",
        );
        return;
      }
      await handleProcessCompanionText(text);
    } catch {
      setErrorMsg(
        "Clipboard read was blocked by the browser. Paste the JSON into the box below and click Process.",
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
              <span className="firo-miro-modal__miro-badge">Miro Parity</span>
            </h2>
            <p className="firo-miro-modal__subtitle">
              {isEncryptedRtb
                ? "Miro KMS backup detected. Complete import with full media and layout fidelity."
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

          {/* Mode 1: KMS Encrypted RTB helper */}
          {isEncryptedRtb && (
            <>
              {rtbArchive && (
                <div className="firo-miro-modal__banner-success">
                  <strong>
                    ✓ Extracted {rtbArchive.mediaFiles.size} media assets
                  </strong>{" "}
                  from archive.
                </div>
              )}

              <div className="firo-miro-modal__step">
                <span className="firo-miro-modal__step-title">
                  1. Run companion script in your Miro board
                </span>
                <p className="firo-miro-modal__step-desc">
                  Open your Miro board, open Developer Tools (<code>F12</code>{" "}
                  or <code>Cmd+Opt+I</code>) &rarr; <strong>Console</strong>,
                  then paste and execute this script:
                </p>
                <div className="firo-miro-modal__script-box">
                  <code>{MIRO_COMPANION_EXPORT_SCRIPT}</code>
                  <button
                    type="button"
                    className="firo-miro-modal__copy-btn"
                    onClick={handleCopyScript}
                  >
                    {copiedCmd ? "Copied!" : "Copy Script"}
                  </button>
                </div>
              </div>

              <div className="firo-miro-modal__step">
                <span className="firo-miro-modal__step-title">
                  2. Load companion items
                </span>
                <div className="firo-miro-modal__action-row">
                  <button
                    type="button"
                    className="firo-miro-modal__primary-btn"
                    disabled={isProcessing}
                    onClick={handlePasteClipboard}
                  >
                    {isProcessing
                      ? "Processing..."
                      : "Paste from Clipboard & Finish"}
                  </button>
                  <button
                    type="button"
                    className="firo-miro-modal__secondary-btn"
                    disabled={isProcessing}
                    onClick={handlePickFile}
                  >
                    Choose items.json File
                  </button>
                </div>

                <textarea
                  className="firo-miro-modal__textarea"
                  placeholder="Or paste JSON items array directly here..."
                  value={pastedJson}
                  onChange={(e) => setPastedJson(e.target.value)}
                />
                {pastedJson.trim() && (
                  <button
                    type="button"
                    className="firo-miro-modal__primary-btn"
                    style={{ marginTop: 4 }}
                    disabled={isProcessing}
                    onClick={() => handleProcessCompanionText(pastedJson)}
                  >
                    {isProcessing ? "Processing..." : "Process Pasted JSON"}
                  </button>
                )}
              </div>
            </>
          )}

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
                        📝 {itemCounts.stickyNotes} Sticky Notes
                      </span>
                    )}
                    {itemCounts.shapes > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        🔷 {itemCounts.shapes} Shapes
                      </span>
                    )}
                    {itemCounts.tables > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        📊 {itemCounts.tables} Tables
                      </span>
                    )}
                    {itemCounts.cards > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        🗂️ {itemCounts.cards} Cards
                      </span>
                    )}
                    {itemCounts.codeBlocks > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        💻 {itemCounts.codeBlocks} Code Blocks
                      </span>
                    )}
                    {itemCounts.drawings > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        ✏️ {itemCounts.drawings} Drawings
                      </span>
                    )}
                    {itemCounts.connectors > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        ➡️ {itemCounts.connectors} Connectors
                      </span>
                    )}
                    {itemCounts.images > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        🖼️ {itemCounts.images} Images
                      </span>
                    )}
                    {itemCounts.frames > 0 && (
                      <span className="firo-miro-modal__badge-pill">
                        🖼️ {itemCounts.frames} Frames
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

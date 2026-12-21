import { BoardHome } from "@firo/ui";
import React from "react";

import { createFiroDoc, putAsset } from "@firo/doc";
import { mintBoardId } from "@firo/board";
import { serializeBoard } from "@firo/schema";

import { getAssetBytes } from "@firo/doc";

import { loadBoard } from "@firo/schema";

import { exportToPdf } from "@firo/utils/export";

import type {
  ActivityFeedItem,
  BoardCardData,
  BoardContentMatchData,
  TemplateCardData,
} from "@firo/ui";

import { clearActivity, listActivity } from "./board/activity";

import {
  createBlankBoard,
  createBoard,
  createBoardFromTemplate,
  createFolder,
  deleteBoardForever,
  removeSharedBoardFromDevice,
  deleteFolder,
  duplicateBoard,
  formatLastOpened,
  listBoards,
  listFolders,
  renameBoard,
  renameFolder,
  restoreTrashedBoard,
  setBoardFolder,
  toggleStarBoard,
  trashBoard,
  emptyTrash,
} from "./board/library";
import { groupContentMatches, searchBoardsContent } from "./board/search";
import { readHomePrefs, writeHomePrefs } from "./board/homePrefs";
import { BOARD_TEMPLATES, templateById } from "./board/templates";
import { STORAGE_KEYS } from "./app_constants";
import { boardUrl } from "./board/routes";
import {
  downloadBoard,
  exportBoard,
  exportPackagedBoard,
  importBoardFile,
  pickBinaryFile,
  type ExportResult,
  type PackagedExportResult,
} from "./board/files";
import { readBoardPayload } from "./board/storage";

import { type MiroRtbArchive } from "./board/miro";
import { MiroImportModal } from "./components/MiroImportModal";

import type { BoardFolder, BoardMeta } from "./board/library";

/**
 * The board home, wired to the board library.
 *
 * ## The split
 *
 * `BoardHome` is presentational and lives in `@firo/ui`, because it is chrome
 * ([ADR-0022](../../docs/adr/0022-ui-package-owns-the-chrome.md)). This file is
 * the app: it reads and writes storage, decides what "open" means, and hands the
 * component data with no storage in it. Every callback here is a library call
 * plus a refresh; none of them is UI.
 *
 * ## Why opening reloads
 *
 * `openBoard` navigates rather than switching a tree. See `./board/routes.ts`.
 * It also touches the board first, so recents reflects what was actually opened.
 */

const templateCards: TemplateCardData[] = BOARD_TEMPLATES.map((template) => ({
  id: template.id,
  name: template.name,
  description: template.description,
  tags: template.tags,
  color: template.color,
}));

const toCard = (meta: BoardMeta, foldersList: BoardFolder[]): BoardCardData => {
  const folder = meta.folderId
    ? foldersList.find((f) => f.id === meta.folderId)
    : undefined;
  return {
    id: meta.id,
    name: meta.name,
    tags: meta.tags,
    lastOpenedLabel: meta.trashedAt
      ? undefined
      : formatLastOpened(meta.lastOpened),
    trashedLabel: meta.trashedAt ? formatLastOpened(meta.trashedAt) : undefined,
    color: meta.color,
    thumbnail: meta.thumbnail,
    trashed: Boolean(meta.trashedAt),
    folderId: meta.folderId,
    folderName: folder?.name,
    starred: Boolean(meta.starred),
    createdAt: meta.created,
    lastOpenedAt: meta.lastOpened,
    shareRole: meta.share?.role,
    shareUnavailable: meta.share?.unavailable,
  };
};

let cachedMiroRtbArchive: MiroRtbArchive | null = null;

/**
 * The home is chrome, so it follows the chrome's theme. The editor toggles
 * `theme--dark` on its own container, but the home renders outside it, so it
 * resolved its tokens against the light set regardless of the stored theme.
 * This reads the same `firo-theme` key the editor writes (without importing
 * the editor bundle, which the home deliberately never loads) and mirrors
 * its "system" resolution. Kept in sync with `useHandleAppTheme`.
 */
const useHomeThemeIsDark = (): [boolean, () => void] => {
  const readIsDark = (): boolean => {
    const stored = window.localStorage.getItem(
      STORAGE_KEYS.LOCAL_STORAGE_THEME,
    );
    if (stored === "dark") {
      return true;
    }
    if (stored === "system") {
      return (
        window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false
      );
    }
    return false;
  };

  const [isDark, setIsDark] = React.useState<boolean>(readIsDark);

  React.useEffect(() => {
    const mediaQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    const handleChange = () => setIsDark(readIsDark());
    mediaQuery?.addEventListener("change", handleChange);
    window.addEventListener("storage", handleChange);
    return () => {
      mediaQuery?.removeEventListener("change", handleChange);
      window.removeEventListener("storage", handleChange);
    };
  }, []);

  const toggle = React.useCallback(() => {
    const next = !readIsDark();
    window.localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_THEME,
      next ? "dark" : "light",
    );
    setIsDark(next);
  }, []);

  return [isDark, toggle];
};

export const BoardHomeScreen: React.FC = () => {
  const [isDark, toggleTheme] = useHomeThemeIsDark();
  const [boards, setBoards] = React.useState<BoardMeta[] | null>(null);
  const [folders, setFolders] = React.useState<BoardFolder[]>([]);
  const [activities, setActivities] = React.useState<ActivityFeedItem[]>([]);
  const [activeSection, setActiveSection] = React.useState<string>("all");
  const [viewMode, setViewModeState] = React.useState<"grid" | "list">(
    () => readHomePrefs().viewMode,
  );
  const [sortBy, setSortByState] = React.useState<
    "lastOpened" | "created" | "name"
  >(() => readHomePrefs().sortBy);

  const setViewMode = React.useCallback((mode: "grid" | "list") => {
    setViewModeState(mode);
    writeHomePrefs({ viewMode: mode, sortBy: readHomePrefs().sortBy });
  }, []);
  const setSortBy = React.useCallback(
    (sort: "lastOpened" | "created" | "name") => {
      setSortByState(sort);
      writeHomePrefs({ viewMode: readHomePrefs().viewMode, sortBy: sort });
    },
    [],
  );

  // The filter text lives in BoardHome; it is mirrored here so the home's
  // "Inside boards" section can search board *contents*, not just names. The
  // scan reads every live board's payload, so it is debounced rather than run
  // per keystroke, and its result is dropped if a newer query landed first.
  const [filterQuery, setFilterQuery] = React.useState("");
  const [contentMatches, setContentMatches] = React.useState<
    BoardContentMatchData[]
  >([]);
  const [contentSearching, setContentSearching] = React.useState(false);

  React.useEffect(() => {
    const needle = filterQuery.trim();
    if (!needle || activeSection === "trash" || activeSection === "activity") {
      setContentMatches([]);
      setContentSearching(false);
      return;
    }
    let cancelled = false;
    setContentSearching(true);
    const timer = window.setTimeout(() => {
      void searchBoardsContent(needle)
        .then((matches) => {
          if (cancelled) {
            return;
          }
          setContentMatches(groupContentMatches(matches));
          setContentSearching(false);
        })
        .catch(() => {
          if (cancelled) {
            return;
          }
          setContentMatches([]);
          setContentSearching(false);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filterQuery, activeSection, boards]);

  const [miroModalArchive, setMiroModalArchive] =
    React.useState<MiroRtbArchive | null>(null);

  const refresh = React.useCallback(async () => {
    const [allBoards, allFolders, allActivities] = await Promise.all([
      listBoards(),
      listFolders(),
      listActivity({ limit: 50 }),
    ]);
    setBoards(allBoards);
    setFolders(allFolders);
    setActivities(allActivities);
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = (id: string) => {
    window.location.assign(boardUrl(id));
  };

  const handleCreateBlank = async () => {
    open((await createBlankBoard()).id);
  };

  const handleFinishMiroImport = async (
    jsonText: string,
    opts?: { allowHeuristicMediaMatch?: boolean },
  ) => {
    const { id, mutation } = mintBoardId();
    const doc = createFiroDoc();
    doc.commit([mutation]);

    const archiveToUse = miroModalArchive ?? cachedMiroRtbArchive ?? undefined;
    const result = await importBoardFile(doc, jsonText, {
      putAsset: async (hash, data) => {
        await putAsset(hash, data as never, undefined);
      },
      miroRtbArchive: archiveToUse,
      allowHeuristicMediaMatch: opts?.allowHeuristicMediaMatch,
      force: true,
    });

    if (!result.ok) {
      throw new Error(`Import failed: ${result.detail}`);
    }

    const read = doc.read();
    const metaName = read.meta?.name;
    const boardName =
      typeof metaName === "string" &&
      metaName.trim() &&
      metaName !== "Untitled board"
        ? metaName
        : archiveToUse?.board?.name || "Imported Miro Board";

    const payload = JSON.stringify(serializeBoard(read));
    await createBoard({
      id,
      name: boardName,
      payload,
    });

    cachedMiroRtbArchive = null;
    setMiroModalArchive(null);
    open(id);
  };

  const handleImportBoard = async () => {
    const picked = await pickBinaryFile(
      ".firo,.rtb,.excalidraw,.json,.csv,.zip,application/json,application/zip,application/octet-stream,text/csv",
    );
    if (!picked) {
      return;
    }

    const { id, mutation } = mintBoardId();
    const doc = createFiroDoc();
    doc.commit([mutation]);

    const result = await importBoardFile(doc, picked.bytes, {
      putAsset: async (hash, data) => {
        await putAsset(hash, data as never, undefined);
      },
      miroRtbArchive: cachedMiroRtbArchive ?? undefined,
      force: true,
    });

    if (result.ok) {
      cachedMiroRtbArchive = null;
      const read = doc.read();
      const metaName = read.meta?.name;
      const boardName =
        typeof metaName === "string" &&
        metaName.trim() &&
        metaName !== "Untitled board"
          ? metaName
          : picked.name.replace(/\.[^/.]+$/, "");
      const payload = JSON.stringify(serializeBoard(read));
      await createBoard({
        id,
        name: boardName,
        payload,
      });
      open(id);
      return;
    }

    if (result.reason === "miro-rtb-canvas-encrypted") {
      const archive = result.rtbArchive ?? null;
      cachedMiroRtbArchive = archive;
      setMiroModalArchive(archive);
      return;
    }

    alert(`That file could not be imported: ${result.detail}`);
  };

  const handleExportBoard = async (boardId: string, format: "firo" | "pdf") => {
    try {
      const rawPayload = await readBoardPayload(boardId);
      if (!rawPayload) {
        alert("Could not load board data for export.");
        return;
      }
      const doc = createFiroDoc();
      const loaded = loadBoard(JSON.parse(rawPayload));
      doc.load(loaded);
      const meta = (boards ?? []).find((b) => b.id === boardId);
      const boardName = meta?.name || "board";

      if (format === "firo") {
        let result: ExportResult | PackagedExportResult = exportBoard(doc);
        if (!result.ok && result.reason === "assets-not-carried") {
          result = await exportPackagedBoard(doc, {
            readAsset: async (hash) => {
              const bytes = await getAssetBytes(hash);
              return bytes ? new Uint8Array(bytes) : null;
            },
          });
        }
        if (result.ok) {
          downloadBoard({ ...result, filename: `${boardName}.firo` });
        } else {
          alert(`Export failed: ${result.detail}`);
        }
        return;
      }

      if (format === "pdf") {
        const elements = (doc.read().elements as any[]).filter(
          (e) => !e.isDeleted,
        );
        const frames = elements.filter((el) => el.type === "frame");
        const blob = await exportToPdf({
          elements,
          appState: {
            exportBackground: true,
            viewBackgroundColor: "#e4e7ec",
            name: boardName,
          } as any,
          files: {},
          exportMode: frames.length > 0 ? "multi-page-frames" : "single-page",
          frames,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${boardName}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch (err) {
      console.error("Board export failed:", err);
      alert(
        `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleCreateFromTemplate = async (templateId: string) => {
    const template = templateById(templateId);
    if (!template) {
      return;
    }
    open((await createBoardFromTemplate(template)).id);
  };

  const handleRename = async (id: string, name: string) => {
    await renameBoard(id, name);
    await refresh();
  };

  const handleTrash = async (id: string) => {
    await trashBoard(id);
    await refresh();
  };

  const handleRestore = async (id: string) => {
    await restoreTrashedBoard(id);
    await refresh();
  };

  const handleDelete = async (id: string) => {
    await deleteBoardForever(id);
    await refresh();
  };

  // ADR-0037 section 6: the local copy is erased; the server board is
  // untouched and the share link re-joins fresh if it is still live.
  const handleRemoveShared = async (id: string) => {
    await removeSharedBoardFromDevice(id);
    await refresh();
  };

  const handleToggleStar = async (id: string, starred: boolean) => {
    await toggleStarBoard(id, starred);
    await refresh();
  };

  const handleDuplicate = async (id: string) => {
    await duplicateBoard(id);
    await refresh();
  };

  const handleMoveToFolder = async (boardId: string, folderId?: string) => {
    await setBoardFolder(boardId, folderId);
    await refresh();
  };

  const handleCreateFolder = async (name: string, color?: string) => {
    await createFolder(name, color);
    await refresh();
  };

  const handleRenameFolder = async (id: string, name: string) => {
    await renameFolder(id, name);
    await refresh();
  };

  const handleDeleteFolder = async (id: string) => {
    await deleteFolder(id);
    if (activeSection === id) {
      setActiveSection("all");
    }
    await refresh();
  };

  const handleEmptyTrash = async () => {
    await emptyTrash();
    await refresh();
  };

  // Filter boards based on activeSection
  const displayedBoards = React.useMemo(() => {
    if (!boards) {
      return [];
    }
    const live = boards.filter((b) => !b.trashedAt);
    const trashed = boards.filter((b) => Boolean(b.trashedAt));

    if (activeSection === "trash") {
      return trashed;
    }
    if (activeSection === "recent") {
      return [...live].sort((a, b) => b.lastOpened - a.lastOpened);
    }
    if (activeSection === "starred") {
      return live.filter((b) => Boolean(b.starred));
    }
    if (activeSection === "shared") {
      return live.filter((b) => Boolean(b.share));
    }
    if (activeSection === "all") {
      return live;
    }
    // Folder ID
    return live.filter((b) => b.folderId === activeSection);
  }, [boards, activeSection]);

  // Boards the grid already shows for the current filter (name or tag match
  // within the section) must not repeat in "Inside boards": the section's
  // point is finding boards the grid missed.
  const visibleContentMatches = React.useMemo(() => {
    const needle = filterQuery.trim().toLowerCase();
    if (!needle || contentMatches.length === 0) {
      return contentMatches;
    }
    const visibleIds = new Set(
      displayedBoards
        .filter(
          (board) =>
            board.name.toLowerCase().includes(needle) ||
            board.tags.some((tag) => tag.toLowerCase().includes(needle)),
        )
        .map((board) => board.id),
    );
    return contentMatches.filter((match) => !visibleIds.has(match.boardId));
  }, [filterQuery, contentMatches, displayedBoards]);

  // Storage is asynchronous, and rendering an empty home first would flash "no
  // boards yet" at someone who has boards. Nothing is shown until the answer is.
  if (boards === null) {
    return null;
  }

  return (
    <div className={isDark ? "theme--dark" : undefined}>
      <BoardHome
        boards={displayedBoards.map((b) => toCard(b, folders))}
        templates={activeSection === "trash" ? [] : templateCards}
        folders={folders}
        activeSection={activeSection}
        viewMode={viewMode}
        sortBy={sortBy}
        onCreateBlank={handleCreateBlank}
        onImportBoard={handleImportBoard}
        onOpenBoard={open}
        onRenameBoard={handleRename}
        onTrashBoard={handleTrash}
        onRemoveSharedBoard={handleRemoveShared}
        onRestoreBoard={handleRestore}
        onDeleteBoard={handleDelete}
        onCreateFromTemplate={handleCreateFromTemplate}
        onSelectSection={setActiveSection}
        onToggleStarBoard={handleToggleStar}
        onDuplicateBoard={handleDuplicate}
        onMoveBoardToFolder={handleMoveToFolder}
        onCreateFolder={handleCreateFolder}
        onRenameFolder={handleRenameFolder}
        onDeleteFolder={handleDeleteFolder}
        onChangeViewMode={setViewMode}
        onChangeSortBy={setSortBy}
        onExportBoard={handleExportBoard}
        onFilterChange={setFilterQuery}
        contentMatches={visibleContentMatches}
        contentSearching={contentSearching}
        onEmptyTrash={handleEmptyTrash}
        activities={activities}
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onClearActivity={async () => {
          await clearActivity();
          setActivities([]);
        }}
      />

      {miroModalArchive && (
        <MiroImportModal
          isOpen={true}
          onClose={() => setMiroModalArchive(null)}
          rtbArchive={miroModalArchive}
          onCompanionFinish={handleFinishMiroImport}
          onOAuthImport={async (payload) => {
            const { id, mutation } = mintBoardId();
            const doc = createFiroDoc();
            doc.commit([mutation]);
            const result = await importBoardFile(
              doc,
              JSON.stringify({
                format: "firo-miro-companion",
                version: 1,
                boardTitle: payload.boardMeta?.name,
                items: payload.items,
              }),
              {
                putAsset: async (hash, data) => {
                  await putAsset(hash, data as never, undefined);
                },
                miroRtbArchive: {
                  board: payload.boardMeta,
                  mediaFiles: payload.mediaFiles,
                  isEncrypted: false,
                },
                force: true,
              },
            );
            if (!result.ok) {
              throw new Error(`Import failed: ${result.detail}`);
            }
            const read = doc.read();
            const boardName =
              payload.boardMeta?.name || "Imported Miro Board";
            await createBoard({
              id,
              name: boardName,
              payload: JSON.stringify(serializeBoard(read)),
            });
            cachedMiroRtbArchive = null;
            setMiroModalArchive(null);
            open(id);
          }}
        />
      )}
    </div>
  );
};

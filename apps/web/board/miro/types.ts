/**
 * TypeScript definitions for Miro board items and archives.
 *
 * Covers both Miro Web SDK v2 / REST API structures and Miro .rtb backup files.
 */

export interface MiroPosition {
  x: number;
  y: number;
  origin?: "center" | "top-left";
  relativeTo?: "canvas_center" | "parent_top_left" | string;
}

export interface MiroGeometry {
  width: number;
  height: number;
  rotation?: number;
}

export interface MiroStyle {
  fillColor?: string;
  fillOpacity?: number | string;
  borderColor?: string;
  borderWidth?: number | string;
  borderStyle?: "normal" | "dotted" | "dashed";
  borderOpacity?: number | string;
  color?: string;
  textAlign?: "left" | "center" | "right";
  textAlignVertical?: "top" | "middle" | "bottom";
  fontSize?: number | string;
  fontFamily?: string;
  strokeColor?: string;
  strokeStyle?: string;
  strokeWidth?: number | string;
  cardTheme?: string;
  startCap?: string;
  startStrokeCap?: string;
  endCap?: string;
  endStrokeCap?: string;
  [key: string]: unknown;
}

export interface MiroTableCell {
  row?: number;
  column?: number;
  content?: string;
  style?: MiroStyle;
  [key: string]: unknown;
}

export interface MiroTableRow {
  height?: number;
  [key: string]: unknown;
}

export interface MiroTableColumn {
  width?: number;
  [key: string]: unknown;
}

export interface MiroItemData {
  content?: string;
  title?: string;
  description?: string;
  shape?: string;
  url?: string;
  format?: string;
  language?: string;
  code?: string;
  rows?: number | MiroTableRow[];
  columns?: number | MiroTableColumn[];
  cells?: MiroTableCell[];
  status?: string;
  dueDate?: string;
  assignee?: { name?: string; avatarUrl?: string };
  points?: [number, number][];
  lines?: [number, number][][];
  [key: string]: unknown;
}

export interface MiroConnectorEndpoint {
  item?: string;
  position?: { x: number; y: number };
  snapTo?: string;
}

export interface MiroCaption {
  content: string;
  position?: number;
  title?: string;
  [key: string]: unknown;
}

export interface MiroItem {
  id: string;
  type: string;
  data?: MiroItemData;
  style?: MiroStyle;
  position?: MiroPosition;
  geometry?: MiroGeometry;
  parentId?: string | null;
  // Alternative flattened / REST format properties:
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  content?: string;
  title?: string;
  shape?: string;
  start?: MiroConnectorEndpoint;
  end?: MiroConnectorEndpoint;
  startItem?: { id: string };
  endItem?: { id: string };
  captions?: MiroCaption[];
  connectorIds?: string[];
  resourceId?: string | number;
  /** SHA-256 of getFile() bytes from a companion SDK export. */
  mediaSha256?: string;
  /** MIME type reported by item.getFile() during companion export. */
  mediaMime?: string;
  /** Byte length reported by item.getFile() during companion export. */
  mediaSize?: number;
  /** Error message if item.getFile() failed during companion export. */
  mediaError?: string;
  /** Exact array position returned by miro.board.get() for z-order preservation. */
  exportIndex?: number;
  language?: string;
  code?: string;
  rows?: number | MiroTableRow[];
  columns?: number | MiroTableColumn[];
  cells?: MiroTableCell[];
  points?: [number, number][];
  lines?: [number, number][][];
  status?: string;
  dueDate?: string;
  assignee?: { name?: string; avatarUrl?: string };
  [key: string]: unknown;
}

export interface MiroResourceMeta {
  id: number | string;
  name: string;
  extension: string;
  type?: string;
  infected?: boolean;
}

export interface MiroBoardMeta {
  id?: number | string;
  name?: string;
  description?: string;
  iconResourceId?: number | string;
}

export interface MiroRtbArchive {
  board?: MiroBoardMeta;
  resources?: MiroResourceMeta[];
  mediaFiles: Map<string, Uint8Array>;
  isEncrypted: boolean;
  encryptionVersion?: string;
  hasTablesJson?: boolean;
  tablesEncrypted?: boolean;
}

export interface MiroCapturedDoc {
  id?: string;
  widgetId?: string;
  title?: string;
  html: string;
  plainText?: string;
  source: "dom";
}

export interface MiroCapturedTable {
  id?: string;
  widgetId?: string;
  title?: string;
  rows: string[][];
  headerRow?: boolean;
  source: "dom";
}

export interface MiroCompanionEnvelope {
  format: "firo-miro-companion";
  version: 1;
  exportedAt: string;
  boardTitle?: string;
  stats: {
    totalItems: number;
    hashedMedia: number;
    failedMedia: number;
    capturedDocs?: number;
    capturedTables?: number;
  };
  items: MiroItem[];
  capturedDocs?: MiroCapturedDoc[];
  capturedTables?: MiroCapturedTable[];
}

export interface MiroImportReport {
  totalItems: number;
  mediaTotal: number;
  mediaMatchedByHash: number;
  mediaMatchedByIdOrName: number;
  mediaMatchedByHeuristic: number;
  mediaUnmatched: number;
  mediaUnmatchedIds: string[];
  heicTotal: number;
  heicConverted: number;
  heicUnsupported: number;
  documentPlaceholders: number;
  docsImported?: number;
  stubItemsByType: Record<string, number>;
  usedLegacyArrayFormat: boolean;
  warnings: string[];
}

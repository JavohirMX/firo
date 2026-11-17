/**
 * Converts Miro board items into valid Firo schema elements and boards.
 *
 * Handles:
 * - Multi-level frame/section/card hierarchy and recursive coordinate cascades
 * - Sticky notes (square and rectangle, dynamic font scaling, contrast text color)
 * - Shapes (rectangles, rounded rectangles, ellipses, diamonds) with bound text
 * - Standalone text with auto-fitting width and alignment
 * - Frames and sections with containment hierarchy
 * - Connectors: orthogonal elbow routing, curves, line endings, and bound labels
 * - Rich text conversion into ProseMirror format
 * - Multi-strategy image resolution from Miro .rtb backup archives
 * - Stratified z-index layer ordering (outer frames, inner frames, shapes, images, stickies, text, connectors on top)
 */
import { DEFAULT_FONT_FAMILY, FONT_FAMILY, getFontString } from "@firo/common";
import { measureText, wrapText } from "@firo/element";
import { hashBytes } from "@firo/doc";

import type { FontFamilyValues } from "@firo/element/types";

import { miroHtmlToProseMirror } from "./htmlToProseMirror";
import { decodeHtmlEntities, miroHtmlToPlainText } from "./htmlToText";

import type {
  MiroBoardMeta,
  MiroCaption,
  MiroConnectorEndpoint,
  MiroItem,
  MiroResourceMeta,
  MiroTableCell,
} from "./types";

/**
 * Maps a Miro `style.fontFamily` token to a registered Firo family. Miro
 * exports the same font in several shapes ("noto_sans", "NotoSans"), so
 * tokens are normalized before lookup. Families Firo does not ship fall back
 * to the default family, matching the pre-mapping behavior.
 */
export const mapMiroFontFamily = (
  miroFontFamily: string | undefined,
): FontFamilyValues => {
  if (!miroFontFamily) {
    return DEFAULT_FONT_FAMILY;
  }
  switch (miroFontFamily.toLowerCase().replace(/[\s_-]+/g, "")) {
    case "notosans":
      return FONT_FAMILY["Noto Sans"];
    case "opensans":
      return FONT_FAMILY["Open Sans"];
    case "fredokaone":
    case "fredoka":
      return FONT_FAMILY["Fredoka One"];
    case "cascadia":
    case "monospace":
    case "code":
    case "courier":
    case "consolas":
    case "menlo":
      return FONT_FAMILY.Cascadia;
    case "helvetica":
    case "arial":
      return FONT_FAMILY.Helvetica;
    case "comicshanns":
    case "comic":
      return FONT_FAMILY["Comic Shanns"];
    case "liberation":
    case "liberationsans":
      return FONT_FAMILY["Liberation Sans"];
    case "nunito":
      return FONT_FAMILY.Nunito;
    default:
      return DEFAULT_FONT_FAMILY;
  }
};

const MIRO_COLOR_MAP: Readonly<Record<string, string>> = {
  light_yellow: "#fff9b8",
  yellow: "#fbf34c",
  orange: "#ffc470",
  light_green: "#d5f692",
  green: "#8fd14f",
  dark_green: "#0ca789",
  cyan: "#a6e3e9",
  blue: "#70b4ff",
  dark_blue: "#2d9cdb",
  violet: "#c5a3ff",
  magenta: "#ea7ae5",
  pink: "#ffb2d8",
  // light_pink sampled from Miro's own sticky rendering (modal gradient range
  // #ffd2f2-#ffd8f4 on a real board, 2026-10-30); not an official spec hex.
  light_pink: "#ffd5f3",
  red: "#f2647c",
  gray: "#d0d0d0",
  light_gray: "#f0f0f0",
  black: "#333333",
  white: "#ffffff",
  transparent: "transparent",
};

/** Normalize a Miro color string (name or hex) to a CSS hex/string. */
export const normalizeMiroColor = (
  color: string | undefined,
  defaultColor = "transparent",
): string => {
  if (!color) {
    return defaultColor;
  }
  const lower = color.toLowerCase().trim();
  if (lower in MIRO_COLOR_MAP) {
    return MIRO_COLOR_MAP[lower];
  }
  // Fully transparent hex (e.g. #00000000 or #ffffff00)
  if (lower.startsWith("#") && lower.length === 9 && lower.endsWith("00")) {
    return "transparent";
  }
  if (lower.startsWith("#") || lower.startsWith("rgb")) {
    return lower;
  }
  return defaultColor;
};

/** Return white text for dark backgrounds, dark text for light backgrounds. */
export const getContrastingTextColor = (bgColor: string): string => {
  if (!bgColor || bgColor === "transparent") {
    return "#1e1e1e";
  }
  let hex = bgColor.replace("#", "").trim();
  // Expand 3-digit hex (e.g. #333 -> #333333, #fff -> #ffffff)
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  } else if (hex.length === 8) {
    // 8-digit hex: strip alpha for RGB brightness calculation
    hex = hex.substring(0, 6);
  }
  if (hex.length === 6) {
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      const brightness = (r * 299 + g * 587 + b * 114) / 1000;
      return brightness < 130 ? "#ffffff" : "#1e1e1e";
    }
  }
  return "#1e1e1e";
};

/**
 * Computes polygon points for Miro's extended shape library (triangle, star, hexagon, etc.).
 * Returns local [x, y] coordinates forming a closed loop (start point == end point),
 * or null if the shape is a standard primitive (rectangle, ellipse, diamond).
 */
export const getMiroExtendedShapePoints = (
  shapeType: string,
  w: number,
  h: number,
): [number, number][] | null => {
  const s = shapeType.toLowerCase().replace(/[\s_-]+/g, "");
  switch (s) {
    case "triangle":
      return [
        [w / 2, 0],
        [w, h],
        [0, h],
        [w / 2, 0],
      ];
    case "triangledown":
      return [
        [0, 0],
        [w, 0],
        [w / 2, h],
        [0, 0],
      ];
    case "parallelogram": {
      const skew = w * 0.25;
      return [
        [skew, 0],
        [w, 0],
        [w - skew, h],
        [0, h],
        [skew, 0],
      ];
    }
    case "trapezoid": {
      const inset = w * 0.2;
      return [
        [inset, 0],
        [w - inset, 0],
        [w, h],
        [0, h],
        [inset, 0],
      ];
    }
    case "pentagon": {
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const pts: [number, number][] = [];
      for (let i = 0; i < 5; i++) {
        const a = (i * 2 * Math.PI) / 5 - Math.PI / 2;
        pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
      }
      pts.push([pts[0][0], pts[0][1]]);
      return pts;
    }
    case "hexagon": {
      return [
        [w * 0.25, 0],
        [w * 0.75, 0],
        [w, h * 0.5],
        [w * 0.75, h],
        [w * 0.25, h],
        [0, h * 0.5],
        [w * 0.25, 0],
      ];
    }
    case "octagon": {
      const cut = Math.min(w, h) * 0.28;
      return [
        [cut, 0],
        [w - cut, 0],
        [w, cut],
        [w, h - cut],
        [w - cut, h],
        [cut, h],
        [0, h - cut],
        [0, cut],
        [cut, 0],
      ];
    }
    case "star": {
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const pts: [number, number][] = [];
      for (let i = 0; i < 10; i++) {
        const rRatio = i % 2 === 0 ? 1 : 0.42;
        const a = (i * 2 * Math.PI) / 10 - Math.PI / 2;
        pts.push([
          cx + rx * rRatio * Math.cos(a),
          cy + ry * rRatio * Math.sin(a),
        ]);
      }
      pts.push([pts[0][0], pts[0][1]]);
      return pts;
    }
    case "cross": {
      const w1 = w / 3;
      const w2 = (2 * w) / 3;
      const h1 = h / 3;
      const h2 = (2 * h) / 3;
      return [
        [w1, 0],
        [w2, 0],
        [w2, h1],
        [w, h1],
        [w, h2],
        [w2, h2],
        [w2, h],
        [w1, h],
        [w1, h2],
        [0, h2],
        [0, h1],
        [w1, h1],
        [w1, 0],
      ];
    }
    case "rightarrow":
      return [
        [0, h * 0.25],
        [w * 0.6, h * 0.25],
        [w * 0.6, 0],
        [w, h * 0.5],
        [w * 0.6, h],
        [w * 0.6, h * 0.75],
        [0, h * 0.75],
        [0, h * 0.25],
      ];
    case "leftarrow":
      return [
        [w, h * 0.25],
        [w * 0.4, h * 0.25],
        [w * 0.4, 0],
        [0, h * 0.5],
        [w * 0.4, h],
        [w * 0.4, h * 0.75],
        [w, h * 0.75],
        [w, h * 0.25],
      ];
    case "leftrightarrow":
      return [
        [w * 0.25, 0],
        [0, h * 0.5],
        [w * 0.25, h],
        [w * 0.25, h * 0.7],
        [w * 0.75, h * 0.7],
        [w * 0.75, h],
        [w, h * 0.5],
        [w * 0.75, 0],
        [w * 0.75, h * 0.3],
        [w * 0.25, h * 0.3],
        [w * 0.25, 0],
      ];
    case "cylinder":
    case "can": {
      const topArc = h * 0.15;
      return [
        [0, topArc],
        [w * 0.5, 0],
        [w, topArc],
        [w, h - topArc],
        [w * 0.5, h],
        [0, h - topArc],
        [0, topArc],
      ];
    }
    case "wedgeroundrectanglecallout":
    case "roundrectanglecallout": {
      const tailW = Math.min(24, w * 0.2);
      const tailH = Math.min(20, h * 0.2);
      const boxH = h - tailH;
      return [
        [0, 0],
        [w, 0],
        [w, boxH],
        [w * 0.4 + tailW, boxH],
        [w * 0.2, h],
        [w * 0.4, boxH],
        [0, boxH],
        [0, 0],
      ];
    }
    default:
      return null;
  }
};

/** Map Miro line endings / stroke caps to valid Firo Arrowheads. */
export const mapMiroCapToArrowhead = (
  cap: string | undefined | null,
):
  | "arrow"
  | "triangle"
  | "circle"
  | "circle_outline"
  | "diamond"
  | "diamond_outline"
  | "bar"
  | "crowfoot_one"
  | "crowfoot_many"
  | null => {
  if (!cap) {
    return null;
  }
  const lower = cap.toLowerCase().trim();
  switch (lower) {
    case "arrow":
    case "stealth":
    case "open_arrow":
    case "pointed_arrow":
      return "arrow";
    case "triangle":
    case "filled_triangle":
    case "filled_arrow":
      return "triangle";
    case "circle":
    case "oval":
    case "filled_circle":
      return "circle";
    case "circle_outline":
      return "circle_outline";
    case "diamond":
    case "rhombus":
    case "filled_diamond":
      return "diamond";
    case "diamond_outline":
      return "diamond_outline";
    case "bar":
      return "bar";
    case "crowfoot_one":
      return "crowfoot_one";
    case "crowfoot_many":
      return "crowfoot_many";
    case "none":
    default:
      return null;
  }
};

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}

export interface ConvertedAsset {
  hash: string;
  bytes: Uint8Array;
  mimeType: string;
}

export interface MiroItemCounts {
  stickyNotes: number;
  shapes: number;
  connectors: number;
  frames: number;
  tables: number;
  cards: number;
  codeBlocks: number;
  images: number;
  drawings: number;
  embeds: number;
  total: number;
}

export interface MiroConversionResult {
  board: {
    elementSchemaVersion: number;
    recordSchemaVersion: number;
    elementOrder: string[];
    elements: Record<string, unknown>[];
    collections: unknown[];
    records: unknown[];
    meta: {
      name: string;
    };
  };
  assetsToPut: Map<string, ConvertedAsset>;
  warnings: string[];
  itemCounts?: MiroItemCounts;
}

export interface ConvertMiroOptions {
  boardMeta?: MiroBoardMeta;
  resources?: MiroResourceMeta[];
  mediaFiles?: ReadonlyMap<string, Uint8Array>;
}

export const convertMiroItemsToFiro = async (
  items: readonly MiroItem[],
  options: ConvertMiroOptions = {},
): Promise<MiroConversionResult> => {
  const warnings: string[] = [];
  const elements: (Record<string, unknown> & {
    _miroIndex?: number;
    _isCard?: boolean;
  })[] = [];
  const assetsToPut = new Map<string, ConvertedAsset>();

  const itemCounts: MiroItemCounts = {
    stickyNotes: 0,
    shapes: 0,
    connectors: 0,
    frames: 0,
    tables: 0,
    cards: 0,
    codeBlocks: 0,
    images: 0,
    drawings: 0,
    embeds: 0,
    total: 0,
  };

  // --------------------------------------------------------------------------
  // Pass 1: Index items by ID
  // --------------------------------------------------------------------------
  const itemsById = new Map<string, MiroItem>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = String(item.id || `miro_${i}`);
    itemsById.set(id, item);
  }

  // Miro groups become Firo group membership. An item points at its immediate
  // group via `groupId`; a group lists its members (which may include other
  // groups) via `itemsIds`, so nested groups resolve by walking the parent
  // chain. Firo elements carry every ancestor group id on their `groupIds`,
  // which is exactly what the walk produces. Miro ids get a prefix so they
  // can never collide with group ids Firo mints locally.
  const groupParentOf = new Map<string, string>();
  for (const item of items) {
    if (item.type !== "group") {
      continue;
    }
    const groupId = String(item.id);
    const members = Array.isArray(item.itemsIds) ? item.itemsIds : [];
    for (const member of members) {
      const memberId = String(member);
      if (!groupParentOf.has(memberId)) {
        groupParentOf.set(memberId, groupId);
      }
    }
  }
  const resolveGroupIds = (item: MiroItem): string[] => {
    const groupIds: string[] = [];
    const seen = new Set<string>();
    let groupId = item.groupId != null ? String(item.groupId) : null;
    while (groupId && !seen.has(groupId)) {
      seen.add(groupId);
      groupIds.push(`miro_group_${groupId}`);
      groupId = groupParentOf.get(groupId) ?? null;
    }
    return groupIds;
  };

  // --------------------------------------------------------------------------
  // Pass 2: Calculate absolute canvas bounds for each item with recursive cascade
  // For arbitrarily nested elements (stickies inside cards inside frames inside sections).
  // In Miro, child items inside a parent have coordinates measured from the parent's top-left.
  // --------------------------------------------------------------------------
  interface ComputedBounds {
    x: number;
    y: number;
    width: number;
    height: number;
    angle: number;
  }
  const itemBoundsMap = new Map<string, ComputedBounds>();
  const visiting = new Set<string>();

  const getAbsoluteBounds = (itemId: string): ComputedBounds => {
    if (itemBoundsMap.has(itemId)) {
      return itemBoundsMap.get(itemId)!;
    }
    const item = itemsById.get(itemId);
    if (!item) {
      return { x: 0, y: 0, width: 150, height: 150, angle: 0 };
    }
    if (visiting.has(itemId)) {
      // Cycle detected, break cycle gracefully
      return { x: 0, y: 0, width: 150, height: 150, angle: 0 };
    }
    visiting.add(itemId);

    let width = Math.max(10, item.geometry?.width ?? item.width ?? 150);
    let height = Math.max(10, item.geometry?.height ?? item.height ?? 150);

    // Default dimensions for known Miro item types when geometry is omitted
    if (item.type === "sticky_note" && !item.geometry?.width && !item.width) {
      const isRect =
        item.shape === "rectangle" || item.data?.shape === "rectangle";
      width = isRect ? 240 : 200;
      height = isRect ? 160 : 200;
    } else if (item.type === "frame" && !item.geometry?.width && !item.width) {
      width = 800;
      height = 600;
    } else if (
      item.type === "section" &&
      !item.geometry?.width &&
      !item.width
    ) {
      width = 1000;
      height = 800;
    } else if (
      (item.type === "card" || item.type === "app_card") &&
      !item.geometry?.width &&
      !item.width
    ) {
      width = 300;
      height = 180;
    } else if (
      (item.type === "table" || item.type === "matrix") &&
      !item.geometry?.width &&
      !item.width
    ) {
      width = 600;
      height = 360;
    } else if (
      (item.type === "code_block" ||
        item.type === "code" ||
        item.type === "code_widget") &&
      !item.geometry?.width &&
      !item.width
    ) {
      width = 440;
      height = 240;
    } else if (
      (item.type === "mindmap_node" || item.type === "mind_map") &&
      !item.geometry?.width &&
      !item.width
    ) {
      width = 200;
      height = 60;
    }

    const rawPts = item.points ?? item.data?.points ?? item.lines?.[0];
    let ptMinX = Infinity;
    let ptMaxX = -Infinity;
    let ptMinY = Infinity;
    let ptMaxY = -Infinity;
    if (Array.isArray(rawPts) && rawPts.length > 0) {
      for (const p of rawPts) {
        if (Array.isArray(p) && p.length >= 2) {
          if (p[0] < ptMinX) {
            ptMinX = p[0];
          }
          if (p[0] > ptMaxX) {
            ptMaxX = p[0];
          }
          if (p[1] < ptMinY) {
            ptMinY = p[1];
          }
          if (p[1] > ptMaxY) {
            ptMaxY = p[1];
          }
        }
      }
      if (
        Number.isFinite(ptMinX) &&
        Number.isFinite(ptMaxX) &&
        !item.geometry?.width &&
        !item.width
      ) {
        width = Math.max(10, ptMaxX - ptMinX);
        height = Math.max(10, ptMaxY - ptMinY);
      }
    }

    let rawX = item.position?.x ?? item.x;
    let rawY = item.position?.y ?? item.y;
    let origin =
      item.position?.origin ??
      (item.origin as "center" | "top-left" | undefined);

    if (rawX === undefined) {
      rawX = Number.isFinite(ptMinX) ? ptMinX : 0;
      origin = origin ?? "top-left";
    }
    if (rawY === undefined) {
      rawY = Number.isFinite(ptMinY) ? ptMinY : 0;
      origin = origin ?? "top-left";
    }
    origin = origin ?? "center";
    const angle =
      (item.geometry?.rotation ?? item.rotation ?? 0) * (Math.PI / 180);

    const parentId = item.parentId ? String(item.parentId) : null;
    const parentItem = parentId ? itemsById.get(parentId) : undefined;
    const isRelativeToParent =
      Boolean(parentItem) &&
      (item.position?.relativeTo === "parent_top_left" ||
        item.relativeTo === "parent_top_left" ||
        (item.position?.relativeTo !== "canvas_center" &&
          item.relativeTo !== "canvas_center" &&
          item.parentId != null));

    let x: number;
    let y: number;

    if (parentId && parentItem && isRelativeToParent) {
      const parentBounds = getAbsoluteBounds(parentId);
      // In Miro, child coordinates are measured relative to parent top-left
      const localX = origin === "top-left" ? rawX : rawX - width / 2;
      const localY = origin === "top-left" ? rawY : rawY - height / 2;
      x = parentBounds.x + localX;
      y = parentBounds.y + localY;
    } else {
      x = origin === "top-left" ? rawX : rawX - width / 2;
      y = origin === "top-left" ? rawY : rawY - height / 2;
    }

    const result: ComputedBounds = { x, y, width, height, angle };
    visiting.delete(itemId);
    itemBoundsMap.set(itemId, result);
    return result;
  };

  for (const id of itemsById.keys()) {
    getAbsoluteBounds(id);
  }

  // Helper to compute container nesting depth (outer containers = 0)
  const getContainerDepth = (id: string): number => {
    let depth = 0;
    let currentId = id;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const it = itemsById.get(currentId);
      if (!it || !it.parentId) {
        break;
      }
      currentId = String(it.parentId);
      depth++;
    }
    return depth;
  };

  // --------------------------------------------------------------------------
  // Pass 3: Pre-index media files from Miro .rtb backup
  // --------------------------------------------------------------------------
  const mediaByResourceId = new Map<
    string,
    { bytes: Uint8Array; ext: string }
  >();
  const mediaByFilename = new Map<string, { bytes: Uint8Array; ext: string }>();

  const mediaByHash = new Map<string, { bytes: Uint8Array; ext: string }>();

  if (options.mediaFiles) {
    for (const [rawFilename, bytes] of options.mediaFiles) {
      const cleanFilename = rawFilename.replace(/^.*[\\/]/, "").toLowerCase();
      let ext = cleanFilename.split(".").pop()?.toLowerCase() ?? "png";

      // Magic byte sniffing if ext is missing, generic, or binary
      if (bytes.length >= 4) {
        if (
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47
        ) {
          ext = "png";
        } else if (
          bytes[0] === 0xff &&
          bytes[1] === 0xd8 &&
          bytes[2] === 0xff
        ) {
          ext = "jpg";
        } else if (
          bytes[0] === 0x47 &&
          bytes[1] === 0x49 &&
          bytes[2] === 0x46
        ) {
          ext = "gif";
        } else if (
          bytes.length >= 12 &&
          bytes[8] === 0x57 &&
          bytes[9] === 0x45 &&
          bytes[10] === 0x42 &&
          bytes[11] === 0x50
        ) {
          ext = "webp";
        } else if (
          bytes[0] === 0x25 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x44 &&
          bytes[3] === 0x46
        ) {
          ext = "pdf";
        }
      }

      const mediaEntry = { bytes, ext };
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      mediaByHash.set(await hashBytes(buffer), mediaEntry);

      // Match numeric IDs anywhere in filename (e.g. "999111.png", "img_34587645123456789_0.png")
      const digitMatches = cleanFilename.match(/\d{5,25}/g);
      if (digitMatches) {
        for (const digits of digitMatches) {
          if (!mediaByResourceId.has(digits)) {
            mediaByResourceId.set(digits, mediaEntry);
          }
        }
      }
      const match = cleanFilename.match(/^(\d+)(?:\.([^.]+))?$/);
      if (match) {
        mediaByResourceId.set(match[1], {
          bytes,
          ext: match[2]?.toLowerCase() ?? ext,
        });
      }

      // UUID matching
      const uuidMatch = cleanFilename.match(
        /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,
      );
      if (uuidMatch) {
        mediaByResourceId.set(uuidMatch[0].toLowerCase(), mediaEntry);
      }

      // Name without extension
      const nameWithoutExt = cleanFilename.replace(/\.[^/.]+$/, "");
      if (nameWithoutExt) {
        mediaByResourceId.set(nameWithoutExt, mediaEntry);
      }

      mediaByFilename.set(cleanFilename, mediaEntry);
      mediaByFilename.set(rawFilename.toLowerCase(), mediaEntry);
    }
  }

  // Also map resource names and ids from resources.json
  const resourceIdByName = new Map<string, string | null>();
  if (options.resources) {
    for (const res of options.resources) {
      const resId = res.id != null ? String(res.id) : "";
      const resName = res.name ? String(res.name).toLowerCase() : "";
      if (resName && resId) {
        const previous = resourceIdByName.get(resName);
        resourceIdByName.set(
          resName,
          previous === undefined || previous === resId ? resId : null,
        );
      }
      if (resId && resName) {
        const media =
          mediaByFilename.get(resName) ?? mediaByResourceId.get(resName);
        if (media && !mediaByResourceId.has(resId)) {
          mediaByResourceId.set(resId, media);
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Pass 4: Convert Miro items to Firo elements
  // --------------------------------------------------------------------------
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const id = String(item.id || `miro_${i}`);
    const bounds = itemBoundsMap.get(id) ?? {
      x: 0,
      y: 0,
      width: 150,
      height: 150,
      angle: 0,
    };

    // Calculate containment hierarchy across arbitrary nesting levels
    const parentId = item.parentId ? String(item.parentId) : null;
    let enclosingFrameId: string | null = null;
    let currentParentId = parentId;
    const visitedParents = new Set<string>();

    while (currentParentId && !visitedParents.has(currentParentId)) {
      visitedParents.add(currentParentId);
      const parent = itemsById.get(currentParentId);
      if (!parent) {
        break;
      }
      if (parent.type === "frame" || parent.type === "section") {
        enclosingFrameId = currentParentId;
        break;
      }
      currentParentId = parent.parentId ? String(parent.parentId) : null;
    }

    const containerId = parentId && itemsById.has(parentId) ? parentId : null;

    const itemGroupIds = resolveGroupIds(item);

    const baseFields = {
      id,
      version: 1,
      versionNonce: Math.floor(Math.random() * 1000000),
      index: null,
      isDeleted: false,
      groupIds: itemGroupIds,
      frameId: enclosingFrameId,
      containerId: containerId ?? enclosingFrameId,
      boundElements: [],
      opacity: item.style?.fillOpacity
        ? Number(item.style.fillOpacity) * 100
        : 100,
      roughness: 0,
      strokeWidth: item.style?.borderWidth ? Number(item.style.borderWidth) : 1,
      strokeStyle:
        item.style?.borderStyle === "dashed"
          ? "dashed"
          : item.style?.borderStyle === "dotted"
          ? "dotted"
          : "solid",
      fillStyle: "solid",
      created: Date.now(),
      updated: Date.now(),
      _miroIndex: i,
    };

    switch (item.type) {
      case "section":
      case "frame": {
        itemCounts.frames++;
        itemCounts.total++;
        const title =
          item.data?.title ??
          item.title ??
          (item.type === "section" ? "Section" : "Frame");
        elements.push({
          ...baseFields,
          ...bounds,
          type: "frame",
          // Miro HTML-escapes frame/section titles on export (e.g. "Ana&#39;s")
          // even though they are plain-text fields, so decode them here.
          name: decodeHtmlEntities(String(title)),
          backgroundColor: normalizeMiroColor(
            item.style?.fillColor,
            item.type === "section" ? "#f5f5f5" : "transparent",
          ),
          strokeColor: item.type === "section" ? "#9e9e9e" : "#b8b8b8",
          strokeWidth: 1,
        });
        break;
      }

      case "sticky_note": {
        itemCounts.stickyNotes++;
        itemCounts.total++;
        const rawContent = item.data?.content ?? item.content;
        const text = miroHtmlToPlainText(rawContent);
        const richText = miroHtmlToProseMirror(rawContent);
        const bg = normalizeMiroColor(item.style?.fillColor, "#fff9b8");
        const textColor = getContrastingTextColor(bg);

        // Preserve an explicit Miro size; presets are only defaults.
        const rawFontSize = Number(item.style?.fontSize ?? item.fontSize);
        let fontSize: number;
        if (Number.isFinite(rawFontSize) && rawFontSize > 0) {
          fontSize = rawFontSize;
        } else {
          fontSize =
            text.length > 200
              ? 16
              : text.length > 80
              ? 20
              : text.length > 25
              ? 28
              : 36;
        }

        elements.push({
          ...baseFields,
          ...bounds,
          baseHeight: bounds.height,
          type: "stickynote",
          text,
          richText,
          fontSize,
          fontFamily: mapMiroFontFamily(item.style?.fontFamily),
          textAlign: item.style?.textAlign ?? "center",
          verticalAlign: item.style?.textAlignVertical ?? "middle",
          backgroundColor: bg,
          strokeColor: textColor,
          isContainer: false,
        });
        break;
      }

      case "shape": {
        itemCounts.shapes++;
        itemCounts.total++;
        const shapeType = String(
          item.data?.shape ?? item.shape ?? "rectangle",
        ).toLowerCase();
        const extendedPoints = getMiroExtendedShapePoints(
          shapeType,
          bounds.width,
          bounds.height,
        );

        const bg = normalizeMiroColor(item.style?.fillColor, "transparent");
        const stroke = normalizeMiroColor(item.style?.borderColor, "#1e1e1e");
        const rawContent = item.data?.content ?? item.content;
        const contentText = miroHtmlToPlainText(rawContent);
        const richText = miroHtmlToProseMirror(rawContent);

        const boundElements: { id: string; type: "text" }[] = [];
        const textId = `${id}_text`;

        if (contentText) {
          boundElements.push({ id: textId, type: "text" });
        }

        if (extendedPoints) {
          // Extended polygon shape (triangle, star, hexagon, trapezoid, etc.)
          const shapeGroup = `miro_shape_${id}`;
          const shapeGroupIds = [...itemGroupIds, shapeGroup];

          // Transparent bindable container so connectors targeting `id` can bind properly
          elements.push({
            ...baseFields,
            ...bounds,
            id,
            type: "rectangle",
            backgroundColor: "transparent",
            strokeColor: "transparent",
            strokeWidth: 0,
            roundness: null,
            groupIds: shapeGroupIds,
            boundElements,
          });

          // Precise polygon element
          elements.push({
            ...baseFields,
            id: `${id}_polygon`,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            angle: bounds.angle,
            type: "line",
            points: extendedPoints,
            isPathALoop: true,
            backgroundColor: bg,
            strokeColor: stroke,
            strokeWidth: Math.max(1, baseFields.strokeWidth),
            strokeStyle: baseFields.strokeStyle,
            roundness: null,
            groupIds: shapeGroupIds,
            boundElements: [],
          });
        } else {
          // Standard primitive
          let firoType: "rectangle" | "ellipse" | "diamond" = "rectangle";
          let roundness: { type: number } | null = null;

          if (shapeType === "circle" || shapeType === "oval") {
            firoType = "ellipse";
          } else if (shapeType === "rhombus" || shapeType === "diamond") {
            firoType = "diamond";
          } else if (
            shapeType === "round_rectangle" ||
            shapeType === "rounded_rectangle"
          ) {
            firoType = "rectangle";
            roundness = { type: 3 }; // ADAPTIVE_RADIUS
          }

          elements.push({
            ...baseFields,
            ...bounds,
            type: firoType,
            backgroundColor: bg,
            strokeColor: stroke,
            roundness,
            boundElements,
          });
        }

        if (contentText) {
          // The export carries an explicit text color per shape; only fall
          // back to the contrast heuristic when it is absent.
          const textColor = item.style?.color
            ? normalizeMiroColor(item.style.color, "#1e1e1e")
            : getContrastingTextColor(bg);
          const rawFontSize = Number(item.style?.fontSize ?? item.fontSize);
          let fontSize: number;
          if (Number.isFinite(rawFontSize) && rawFontSize > 0) {
            fontSize = rawFontSize;
          } else {
            const defaultBase =
              contentText.length > 120 ? 14 : contentText.length > 50 ? 16 : 20;
            const scale =
              Number(
                item.scale ?? item.data?.scale ?? (item.geometry as any)?.scale,
              ) || 1;
            fontSize = Math.max(
              10,
              Math.min(64, Math.round(defaultBase * scale)),
            );
          }

          const exportedVAlign = item.style?.textAlignVertical;
          const labelFont = getFontString({
            fontSize,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
          });
          const wrappedText = wrapText(contentText, labelFont, bounds.width);
          const labelMetrics = measureText(wrappedText, labelFont, 1.25 as any);
          let labelY = bounds.y;
          if (exportedVAlign === "middle") {
            labelY =
              bounds.y + Math.max(0, (bounds.height - labelMetrics.height) / 2);
          } else if (exportedVAlign === "bottom") {
            labelY =
              bounds.y + Math.max(0, bounds.height - labelMetrics.height);
          }

          elements.push({
            ...baseFields,
            id: textId,
            x: bounds.x,
            y: labelY,
            width: bounds.width,
            height: labelMetrics.height,
            angle: bounds.angle,
            type: "text",
            text: wrappedText,
            richText,
            fontSize,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
            textAlign: item.style?.textAlign ?? "center",
            verticalAlign: item.style?.textAlignVertical ?? "middle",
            strokeColor: textColor,
            backgroundColor: "transparent",
            containerId: id,
            groupIds: extendedPoints
              ? [...itemGroupIds, `miro_shape_${id}`]
              : itemGroupIds,
            autoResize: false,
            lineHeight: 1.25,
          });
        }
        break;
      }

      case "text": {
        itemCounts.total++;
        const rawContent = item.data?.content ?? item.content;
        const text = miroHtmlToPlainText(rawContent);
        const richText = miroHtmlToProseMirror(rawContent);
        const color = normalizeMiroColor(item.style?.color, "#1e1e1e");
        const scale =
          Number(
            item.scale ?? item.data?.scale ?? (item.geometry as any)?.scale,
          ) || 1;
        const rawFontSize = Number(item.style?.fontSize ?? item.fontSize);
        const baseFontSize =
          Number.isFinite(rawFontSize) && rawFontSize > 0 ? rawFontSize : 18;
        const fontSize =
          baseFontSize * (Number.isFinite(scale) && scale > 0 ? scale : 1);

        elements.push({
          ...baseFields,
          ...bounds,
          type: "text",
          text,
          richText,
          fontSize,
          fontFamily: mapMiroFontFamily(item.style?.fontFamily),
          textAlign: item.style?.textAlign ?? "left",
          verticalAlign: item.style?.textAlignVertical ?? "top",
          strokeColor: color,
          backgroundColor: "transparent",
          autoResize: true,
          lineHeight: 1.25,
        });
        break;
      }

      case "table":
      case "matrix": {
        itemCounts.tables++;
        itemCounts.total++;

        const rawCols = item.data?.columns ?? item.columns;
        const rawRows = item.data?.rows ?? item.rows;
        const rawCells = (item.data?.cells ?? item.cells) as
          | MiroTableCell[]
          | undefined;

        let numCols = 3;
        let colWidths: number[] = [];
        if (Array.isArray(rawCols) && rawCols.length > 0) {
          numCols = rawCols.length;
          colWidths = rawCols.map(
            (c) => Number(c?.width) || bounds.width / numCols,
          );
        } else if (typeof rawCols === "number" && rawCols > 0) {
          numCols = rawCols;
          colWidths = Array(numCols).fill(bounds.width / numCols);
        } else {
          colWidths = [bounds.width / 3, bounds.width / 3, bounds.width / 3];
        }

        let numRows = 3;
        let rowHeights: number[] = [];
        if (Array.isArray(rawRows) && rawRows.length > 0) {
          numRows = rawRows.length;
          rowHeights = rawRows.map(
            (r) => Number(r?.height) || bounds.height / numRows,
          );
        } else if (typeof rawRows === "number" && rawRows > 0) {
          numRows = rawRows;
          rowHeights = Array(numRows).fill(bounds.height / numRows);
        } else {
          rowHeights = [
            bounds.height / 3,
            bounds.height / 3,
            bounds.height / 3,
          ];
        }

        const tableGroupId = `miro_table_${id}`;
        const tableGroupIds = [...itemGroupIds, tableGroupId];

        const cellsByRowCol = new Map<string, MiroTableCell>();
        if (Array.isArray(rawCells)) {
          for (let cIdx = 0; cIdx < rawCells.length; cIdx++) {
            const cell = rawCells[cIdx];
            const r = cell.row ?? Math.floor(cIdx / numCols);
            const c = cell.column ?? cIdx % numCols;
            cellsByRowCol.set(`${r}_${c}`, cell);
          }
        }

        let currentY = bounds.y;
        for (let r = 0; r < numRows; r++) {
          const rh = rowHeights[r] ?? bounds.height / numRows;
          let currentX = bounds.x;
          for (let c = 0; c < numCols; c++) {
            const cw = colWidths[c] ?? bounds.width / numCols;
            const cellKey = `${r}_${c}`;
            const cellData = cellsByRowCol.get(cellKey);
            const cellId = `${id}_cell_${r}_${c}`;
            const cellTextId = `${cellId}_text`;

            const cellContentRaw =
              cellData?.content ?? (cellData as any)?.text ?? "";
            const cellText = miroHtmlToPlainText(cellContentRaw);
            const cellRichText = miroHtmlToProseMirror(cellContentRaw);

            const isHeader = r === 0;
            const defaultCellBg = isHeader ? "#f5f6f8" : "#ffffff";
            const cellBg = normalizeMiroColor(
              cellData?.style?.fillColor,
              defaultCellBg,
            );
            const cellTextColor = cellData?.style?.color
              ? normalizeMiroColor(cellData.style.color, "#1e1e1e")
              : getContrastingTextColor(cellBg);

            const cellBoundElements: { id: string; type: "text" }[] = [];
            if (cellText) {
              cellBoundElements.push({ id: cellTextId, type: "text" });
            }

            elements.push({
              ...baseFields,
              id: cellId,
              x: currentX,
              y: currentY,
              width: cw,
              height: rh,
              angle: bounds.angle,
              type: "rectangle",
              backgroundColor: cellBg,
              strokeColor: "#d0d0d0",
              strokeWidth: 1,
              strokeStyle: "solid",
              roundness: null,
              groupIds: tableGroupIds,
              boundElements: cellBoundElements,
            });

            if (cellText) {
              const cellFontSize = Number(cellData?.style?.fontSize) || 13;
              const cellFont = getFontString({
                fontSize: cellFontSize,
                fontFamily: mapMiroFontFamily(cellData?.style?.fontFamily),
              });
              const cellPadding = 8;
              const maxTextW = Math.max(20, cw - cellPadding * 2);
              const wrappedCellText = wrapText(cellText, cellFont, maxTextW);
              const metrics = measureText(
                wrappedCellText,
                cellFont,
                1.25 as any,
              );
              const textY = currentY + Math.max(2, (rh - metrics.height) / 2);

              elements.push({
                ...baseFields,
                id: cellTextId,
                x: currentX + cellPadding,
                y: textY,
                width: maxTextW,
                height: metrics.height,
                angle: bounds.angle,
                type: "text",
                text: wrappedCellText,
                richText: cellRichText,
                fontSize: cellFontSize,
                fontFamily: mapMiroFontFamily(cellData?.style?.fontFamily),
                textAlign: cellData?.style?.textAlign ?? "left",
                verticalAlign: cellData?.style?.textAlignVertical ?? "middle",
                strokeColor: cellTextColor,
                backgroundColor: "transparent",
                containerId: cellId,
                groupIds: tableGroupIds,
                autoResize: false,
                lineHeight: 1.25,
              });
            }

            currentX += cw;
          }
          currentY += rh;
        }
        break;
      }

      case "code_block":
      case "code":
      case "code_widget": {
        itemCounts.codeBlocks++;
        itemCounts.total++;

        const rawCode =
          item.data?.content ??
          item.content ??
          item.data?.code ??
          item.code ??
          "";
        const codeText =
          typeof rawCode === "string" ? rawCode : String(rawCode ?? "");
        const lang = String(item.data?.language ?? item.language ?? "")
          .trim()
          .toUpperCase();

        const codeGroupId = `miro_code_${id}`;
        const codeGroupIds = [...itemGroupIds, codeGroupId];
        const containerTextId = `${id}_text`;

        const hasLangBadge = Boolean(lang);
        const headerH = hasLangBadge ? 28 : 0;
        const padX = 16;
        const padY = 16;

        elements.push({
          ...baseFields,
          ...bounds,
          type: "rectangle",
          backgroundColor: "#1e1e1e",
          strokeColor: "#333333",
          strokeWidth: 1,
          roundness: { type: 3 },
          groupIds: codeGroupIds,
          boundElements: [{ id: containerTextId, type: "text" }],
        });

        if (hasLangBadge) {
          const badgeId = `${id}_badge`;
          elements.push({
            ...baseFields,
            id: badgeId,
            x: bounds.x + bounds.width - 80,
            y: bounds.y + 8,
            width: 68,
            height: 18,
            angle: bounds.angle,
            type: "text",
            text: lang,
            richText: miroHtmlToProseMirror(lang),
            fontSize: 10,
            fontFamily: FONT_FAMILY.Cascadia,
            textAlign: "right",
            verticalAlign: "top",
            strokeColor: "#858585",
            backgroundColor: "transparent",
            groupIds: codeGroupIds,
            autoResize: false,
            lineHeight: 1.25,
          });
        }

        elements.push({
          ...baseFields,
          id: containerTextId,
          x: bounds.x + padX,
          y: bounds.y + padY + headerH,
          width: Math.max(40, bounds.width - padX * 2),
          height: Math.max(20, bounds.height - padY * 2 - headerH),
          angle: bounds.angle,
          type: "text",
          text: codeText,
          richText: miroHtmlToProseMirror(codeText),
          fontSize: 13,
          fontFamily: FONT_FAMILY.Cascadia,
          textAlign: "left",
          verticalAlign: "top",
          strokeColor: "#d4d4d4",
          backgroundColor: "transparent",
          containerId: id,
          groupIds: codeGroupIds,
          autoResize: false,
          lineHeight: 1.25,
        });
        break;
      }

      case "drawing":
      case "pen": {
        itemCounts.drawings++;
        itemCounts.total++;

        const rawPts = item.points ?? item.data?.points ?? item.lines?.[0];
        let localPoints: [number, number][] = [];
        if (Array.isArray(rawPts) && rawPts.length > 0) {
          let minX = Infinity;
          let minY = Infinity;
          for (const p of rawPts) {
            if (Array.isArray(p) && p.length >= 2) {
              if (p[0] < minX) {
                minX = p[0];
              }
              if (p[1] < minY) {
                minY = p[1];
              }
            }
          }
          localPoints = rawPts.map((p) => [p[0] - minX, p[1] - minY]);
        }
        if (localPoints.length === 0) {
          localPoints = [
            [0, 0],
            [bounds.width, bounds.height],
          ];
        }

        const strokeColor = normalizeMiroColor(
          item.style?.strokeColor ?? item.style?.color,
          "#1e1e1e",
        );
        const strokeWidth = Number(item.style?.strokeWidth) || 2;

        elements.push({
          ...baseFields,
          ...bounds,
          type: "freedraw",
          points: localPoints,
          pressures: Array(localPoints.length).fill(0.5),
          simulatePressure: true,
          strokeColor,
          strokeWidth,
          backgroundColor: "transparent",
        });
        break;
      }

      case "mindmap_node":
      case "mind_map": {
        itemCounts.shapes++;
        itemCounts.total++;

        const rawContent = item.data?.content ?? item.content;
        const text = miroHtmlToPlainText(rawContent);
        const richText = miroHtmlToProseMirror(rawContent);
        const bg = normalizeMiroColor(item.style?.fillColor, "#ffffff");
        const stroke = normalizeMiroColor(
          item.style?.borderColor ?? item.style?.color,
          "#2d9cdb",
        );
        const textColor = item.style?.color
          ? normalizeMiroColor(item.style.color, "#1e1e1e")
          : getContrastingTextColor(bg);

        const nodeTextId = `${id}_text`;
        const boundElements: { id: string; type: "text" }[] = [];
        if (text) {
          boundElements.push({ id: nodeTextId, type: "text" });
        }

        elements.push({
          ...baseFields,
          ...bounds,
          type: "rectangle",
          backgroundColor: bg,
          strokeColor: stroke,
          roundness: { type: 3 },
          boundElements,
        });

        if (text) {
          const fontSize = Number(item.style?.fontSize) || 14;
          const nodeFont = getFontString({
            fontSize,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
          });
          const wrapped = wrapText(text, nodeFont, bounds.width);
          const metrics = measureText(wrapped, nodeFont, 1.25 as any);

          elements.push({
            ...baseFields,
            id: nodeTextId,
            x: bounds.x,
            y: bounds.y + Math.max(0, (bounds.height - metrics.height) / 2),
            width: bounds.width,
            height: metrics.height,
            angle: bounds.angle,
            type: "text",
            text: wrapped,
            richText,
            fontSize,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
            textAlign: item.style?.textAlign ?? "center",
            verticalAlign: "middle",
            strokeColor: textColor,
            backgroundColor: "transparent",
            containerId: id,
            autoResize: false,
            lineHeight: 1.25,
          });
        }
        break;
      }

      case "curve":
      case "connector":
      case "line": {
        const hasEndpoints = Boolean(
          item.start?.item ||
            item.end?.item ||
            item.startItem?.id ||
            item.endItem?.id,
        );
        const hasPoints = Array.isArray(item.points) && item.points.length > 0;

        if (item.type === "curve" && hasPoints && !hasEndpoints) {
          itemCounts.drawings++;
          itemCounts.total++;
          const rawPts = item.points!;
          let minX = Infinity;
          let minY = Infinity;
          for (const p of rawPts) {
            if (Array.isArray(p) && p.length >= 2) {
              if (p[0] < minX) {
                minX = p[0];
              }
              if (p[1] < minY) {
                minY = p[1];
              }
            }
          }
          const localPoints: [number, number][] = rawPts.map((p) => [
            p[0] - minX,
            p[1] - minY,
          ]);

          elements.push({
            ...baseFields,
            ...bounds,
            type: "freedraw",
            points: localPoints,
            pressures: Array(localPoints.length).fill(0.5),
            simulatePressure: true,
            strokeColor: normalizeMiroColor(
              item.style?.strokeColor ?? item.style?.color,
              "#1e1e1e",
            ),
            strokeWidth: Number(item.style?.strokeWidth) || 2,
            backgroundColor: "transparent",
          });
          break;
        }

        if (item.type === "curve" && !hasEndpoints && !hasPoints) {
          warnings.push(`Unsupported Miro item type "curve" (id: ${id})`);
          break;
        }

        itemCounts.connectors++;
        itemCounts.total++;
        let startX = bounds.x;
        let startY = bounds.y;
        let endX = bounds.x + bounds.width;
        let endY = bounds.y + bounds.height;

        const startItemId = item.start?.item ?? item.startItem?.id;
        const endItemId = item.end?.item ?? item.endItem?.id;

        // Real .rtb backups serialize bound endpoints as 0..1 fractions of
        // the bound item's box (with snapTo), not absolute canvas coords.
        const resolveEndpoint = (
          endpoint: MiroConnectorEndpoint | undefined,
          itemId: unknown,
        ): { x: number; y: number } | null => {
          const pos = endpoint?.position;
          if (!pos) {
            return null;
          }
          const b =
            itemId != null ? itemBoundsMap.get(String(itemId)) : undefined;
          if (b && Math.abs(pos.x) <= 1 && Math.abs(pos.y) <= 1) {
            return { x: b.x + pos.x * b.width, y: b.y + pos.y * b.height };
          }
          return { x: pos.x, y: pos.y };
        };
        const bindingFocus = (
          endpoint: MiroConnectorEndpoint | undefined,
        ): number => {
          const pos = endpoint?.position;
          if (!pos) {
            return 0;
          }
          const snap = String(endpoint?.snapTo ?? "").toLowerCase();
          const clamp = (v: number) => Math.max(-1, Math.min(1, v));
          if (snap === "left" || snap === "right") {
            return clamp((pos.y - 0.5) * 2);
          }
          if (snap === "top" || snap === "bottom") {
            return clamp((pos.x - 0.5) * 2);
          }
          return 0;
        };
        const startFocus = bindingFocus(item.start);
        const endFocus = bindingFocus(item.end);

        const sp = resolveEndpoint(item.start, startItemId);
        if (sp) {
          startX = sp.x;
          startY = sp.y;
        } else if (startItemId && itemBoundsMap.has(String(startItemId))) {
          const sb = itemBoundsMap.get(String(startItemId))!;
          startX = sb.x + sb.width / 2;
          startY = sb.y + sb.height / 2;
        }

        const ep = resolveEndpoint(item.end, endItemId);
        if (ep) {
          endX = ep.x;
          endY = ep.y;
        } else if (endItemId && itemBoundsMap.has(String(endItemId))) {
          const eb = itemBoundsMap.get(String(endItemId))!;
          endX = eb.x + eb.width / 2;
          endY = eb.y + eb.height / 2;
        }

        const dx = endX - startX;
        const dy = endY - startY;

        // Arrowheads and stroke caps
        const startCap = item.style?.startCap ?? item.style?.startStrokeCap;
        const endCap =
          item.style?.endCap ??
          item.style?.endStrokeCap ??
          (item.type === "connector" ? "arrow" : undefined);

        const startArrowhead = mapMiroCapToArrowhead(startCap);
        const endArrowhead = mapMiroCapToArrowhead(endCap);

        const startSnap = String(
          item.start?.snapTo ??
            (item.startPosition as any)?.snapTo ??
            (item.start as any)?.snapTo ??
            "",
        )
          .toLowerCase()
          .trim();
        const endSnap = String(
          item.end?.snapTo ??
            (item.endPosition as any)?.snapTo ??
            (item.end as any)?.snapTo ??
            "",
        )
          .toLowerCase()
          .trim();

        // Shape and routing: orthogonal elbow, curve, or straight
        const shape = String(
          item.shape ??
            item.data?.shape ??
            item.style?.connectorShape ??
            item.style?.curveType ??
            "",
        ).toLowerCase();

        const isElbow =
          shape === "elbowed" || shape === "orthogonal" || shape === "elbow";

        const isCurved = shape === "curved" || shape === "arc";

        let points: [number, number][];
        let elbowed = false;
        let roundness: { type: number } | null = null;

        if (isElbow) {
          elbowed = true;
          roundness = null;
          // Generate orthogonal elbow waypoint
          if (dx === 0 || dy === 0) {
            points = [
              [0, 0],
              [dx, dy],
            ];
          } else {
            // Directional routing based on snap attachment
            const isVerticalExit =
              startSnap === "top" ||
              startSnap === "bottom" ||
              (!startSnap && (endSnap === "top" || endSnap === "bottom")) ||
              (!startSnap && !endSnap && Math.abs(dy) > Math.abs(dx));

            if (isVerticalExit) {
              // Route vertically first: down/up halfway, across to end X, then rest of Y
              points = [
                [0, 0],
                [0, dy / 2],
                [dx, dy / 2],
                [dx, dy],
              ];
            } else {
              // Route horizontally first: across halfway, up/down to end Y, then rest of X
              points = [
                [0, 0],
                [dx / 2, 0],
                [dx / 2, dy],
                [dx, dy],
              ];
            }
          }
        } else if (isCurved) {
          elbowed = false;
          roundness = { type: 2 }; // PROPORTIONAL_RADIUS
          points = [
            [0, 0],
            [dx / 2, dy / 2],
            [dx, dy],
          ];
        } else {
          elbowed = false;
          roundness = null;
          points = [
            [0, 0],
            [dx, dy],
          ];
        }

        const stroke = normalizeMiroColor(
          item.style?.strokeColor ?? item.style?.color,
          "#1e1e1e",
        );
        const strokeWidth = Number(item.style?.strokeWidth) || 2;
        const strokeStyle =
          item.style?.strokeStyle === "dashed"
            ? "dashed"
            : item.style?.strokeStyle === "dotted"
            ? "dotted"
            : "solid";

        // Labels / captions extraction
        const captions =
          item.captions ?? (item.data?.captions as MiroCaption[] | undefined);
        let labelContent = "";
        let labelPos = 0.5;

        if (Array.isArray(captions) && captions.length > 0) {
          const cap = captions[0];
          labelContent = cap.content ?? (cap.title as string | undefined) ?? "";
          if (typeof cap.position === "number") {
            labelPos = cap.position;
          }
        } else if (item.caption) {
          labelContent =
            typeof item.caption === "string"
              ? item.caption
              : ((item.caption as Record<string, unknown>).content as string) ??
                "";
        } else if (item.data?.caption) {
          labelContent =
            typeof item.data.caption === "string"
              ? item.data.caption
              : ((item.data.caption as Record<string, unknown>)
                  .content as string) ?? "";
        } else if (item.data?.content && item.type === "connector") {
          labelContent = String(item.data.content);
        }

        const labelText = miroHtmlToPlainText(labelContent);
        const boundElements: { id: string; type: "text" }[] = [];

        if (labelText) {
          const labelId = `${id}_label`;
          boundElements.push({ id: labelId, type: "text" });

          const labelWidth = Math.max(
            40,
            Math.min(220, labelText.length * 8 + 16),
          );
          const labelHeight = 24;
          const labelX = startX + dx * labelPos - labelWidth / 2;
          const labelY = startY + dy * labelPos - labelHeight / 2;

          elements.push({
            ...baseFields,
            id: labelId,
            type: "text",
            x: labelX,
            y: labelY,
            width: labelWidth,
            height: labelHeight,
            angle: 0,
            text: labelText,
            richText: miroHtmlToProseMirror(labelContent),
            fontSize: 14,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
            textAlign: "center",
            verticalAlign: "middle",
            strokeColor: stroke,
            backgroundColor: "transparent",
            containerId: id,
          });
        }

        elements.push({
          ...baseFields,
          id,
          type: "arrow",
          x: startX,
          y: startY,
          width: Math.max(1, Math.abs(dx)),
          height: Math.max(1, Math.abs(dy)),
          points,
          elbowed,
          roundness,
          strokeColor: stroke,
          strokeWidth,
          strokeStyle,
          backgroundColor: "transparent",
          startArrowhead,
          endArrowhead,
          boundElements,
          startBinding: startItemId
            ? { elementId: String(startItemId), focus: startFocus, gap: 1 }
            : null,
          endBinding: endItemId
            ? { elementId: String(endItemId), focus: endFocus, gap: 1 }
            : null,
          bindings: [
            ...(startItemId
              ? [{ elementId: String(startItemId), focus: startFocus, gap: 1 }]
              : []),
            ...(endItemId
              ? [{ elementId: String(endItemId), focus: endFocus, gap: 1 }]
              : []),
          ],
        });
        break;
      }

      case "image":
      case "document": {
        itemCounts.images++;
        itemCounts.total++;
        let fileId: string | null = null;
        let status: "pending" | "saved" = "pending";

        let matchedMedia: { bytes: Uint8Array; ext: string } | undefined;

        // A companion export can carry a SHA-256 from Miro image.getFile().
        // That byte identity survives copied boards with remapped item IDs.
        const mediaHash =
          typeof item.mediaSha256 === "string"
            ? item.mediaSha256.toLowerCase()
            : "";
        if (mediaHash) {
          matchedMedia = mediaByHash.get(mediaHash);
        }

        // 1. Check explicit resourceId
        const explicitResId = String(
          item.resourceId ?? item.data?.resourceId ?? "",
        );
        if (
          !mediaHash &&
          explicitResId &&
          mediaByResourceId.has(explicitResId)
        ) {
          matchedMedia = mediaByResourceId.get(explicitResId);
        }

        // 2. Check URL for /resources/<id> or /<15-22 digits> or filename
        const url = String(
          item.url ??
            item.data?.url ??
            item.data?.imageUrl ??
            item.data?.previewUrl ??
            "",
        );
        if (!mediaHash && !matchedMedia && url) {
          const resMatch =
            url.match(/\/resources\/([a-zA-Z0-9_-]+)/) ||
            url.match(/\/(\d{15,22})/);
          if (resMatch && mediaByResourceId.has(resMatch[1])) {
            matchedMedia = mediaByResourceId.get(resMatch[1]);
          }
          if (!matchedMedia) {
            const urlFileName = url
              .split("/")
              .pop()
              ?.split("?")[0]
              ?.toLowerCase();
            if (urlFileName && mediaByFilename.has(urlFileName)) {
              matchedMedia = mediaByFilename.get(urlFileName);
            }
          }
        }

        // 3. Check item title against resource names and media filenames
        const title = String(
          item.title ?? item.data?.title ?? item.data?.name ?? item.name ?? "",
        )
          .toLowerCase()
          .trim();
        if (!mediaHash && !matchedMedia && title) {
          if (resourceIdByName.has(title)) {
            const resId = resourceIdByName.get(title);
            if (resId) {
              matchedMedia = mediaByResourceId.get(resId);
            }
          } else if (mediaByFilename.has(title)) {
            matchedMedia = mediaByFilename.get(title);
          }
        }

        // 4. Check item.id as resourceId
        if (
          !mediaHash &&
          !matchedMedia &&
          item.id &&
          mediaByResourceId.has(String(item.id))
        ) {
          matchedMedia = mediaByResourceId.get(String(item.id));
        }

        // 5. Check extra resource properties
        if (!mediaHash && !matchedMedia) {
          const extraResId = String(
            item.data?.imageResourceId ??
              item.data?.documentResourceId ??
              (item.data?.resource as any)?.id ??
              "",
          );
          if (extraResId && mediaByResourceId.has(extraResId)) {
            matchedMedia = mediaByResourceId.get(extraResId);
          }
        }

        // Archive order is not an identity link. Keep unresolved media in its
        // original position without inserting a different image as a guess.
        if (!matchedMedia) {
          warnings.push(
            `Image not matched to an archive resource; kept as a pending placeholder (id: ${id})`,
          );
        }

        if (matchedMedia) {
          const buffer = matchedMedia.bytes.buffer.slice(
            matchedMedia.bytes.byteOffset,
            matchedMedia.bytes.byteOffset + matchedMedia.bytes.byteLength,
          ) as ArrayBuffer;
          const hash = await hashBytes(buffer);
          const mimeType =
            matchedMedia.ext === "jpg" || matchedMedia.ext === "jpeg"
              ? "image/jpeg"
              : matchedMedia.ext === "svg"
              ? "image/svg+xml"
              : matchedMedia.ext === "webp"
              ? "image/webp"
              : matchedMedia.ext === "gif"
              ? "image/gif"
              : matchedMedia.ext === "heic"
              ? "image/heic"
              : matchedMedia.ext === "pdf"
              ? "application/pdf"
              : "image/png";

          assetsToPut.set(hash, {
            hash,
            bytes: matchedMedia.bytes,
            mimeType,
          });
          fileId = hash;
          status = "saved";
        }

        elements.push({
          ...baseFields,
          ...bounds,
          type: "image",
          fileId,
          status,
          scale: [1, 1],
          crop: null,
          backgroundColor: "transparent",
          strokeColor: "transparent",
        });
        break;
      }

      case "card":
      case "app_card": {
        itemCounts.cards++;
        itemCounts.total++;

        const title = String(item.data?.title ?? item.title ?? "").trim();
        const rawDesc =
          item.data?.description ??
          (typeof item.description === "string" ? item.description : undefined);
        const desc = miroHtmlToPlainText(rawDesc).trim();

        const bg = normalizeMiroColor(
          typeof item.style?.fillColor === "string"
            ? item.style.fillColor
            : typeof (item.style as any)?.backgroundColor === "string"
            ? (item.style as any).backgroundColor
            : undefined,
          "#ffffff",
        );
        const cardTheme = normalizeMiroColor(
          typeof (item.style as any)?.cardTheme === "string"
            ? (item.style as any).cardTheme
            : typeof (item.data as any)?.cardTheme === "string"
            ? (item.data as any).cardTheme
            : typeof item.style?.borderColor === "string"
            ? item.style.borderColor
            : typeof item.style?.color === "string"
            ? item.style.color
            : undefined,
          "#2d9cdb",
        );

        const cardGroupId = `miro_card_${id}`;
        const cardGroupIds = [...itemGroupIds, cardGroupId];

        const rawStatus = item.data?.status ?? (item as any).status;
        const statusText =
          typeof rawStatus === "string" ? rawStatus.trim() : "";

        // Container rectangle
        const containerTextId = `${id}_text`;
        const boundElements: { id: string; type: "text" }[] = [];
        if (title || desc) {
          boundElements.push({ id: containerTextId, type: "text" });
        }

        elements.push({
          ...baseFields,
          ...bounds,
          id,
          type: "rectangle",
          backgroundColor: bg,
          strokeColor: "#e0e0e0",
          strokeWidth: 1,
          roundness: { type: 3 },
          groupIds: cardGroupIds,
          boundElements,
          _isCard: true,
        });

        // Top accent strip (4px height)
        elements.push({
          ...baseFields,
          id: `${id}_accent`,
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: 4,
          angle: bounds.angle,
          type: "rectangle",
          backgroundColor: cardTheme,
          strokeColor: "transparent",
          strokeWidth: 0,
          roundness: null,
          groupIds: cardGroupIds,
          boundElements: [],
          _isCard: true,
        });

        const contentLines: string[] = [];
        if (title) {
          contentLines.push(title);
        }
        if (desc) {
          contentLines.push(desc);
        }
        const fullPlainText = contentLines.join("\n\n");
        const fullHtml = title
          ? desc
            ? `<p><strong>${title}</strong></p><p>${rawDesc}</p>`
            : `<p><strong>${title}</strong></p>`
          : rawDesc ?? "";
        const richText = miroHtmlToProseMirror(fullHtml);

        const padX = 14;
        const padY = 14;
        const topOffset = 8;
        const hasStatus = Boolean(statusText);
        const bottomOffset = hasStatus ? 30 : 0;
        const textW = Math.max(40, bounds.width - padX * 2);
        const textH = Math.max(
          20,
          bounds.height - padY * 2 - topOffset - bottomOffset,
        );

        if (fullPlainText) {
          elements.push({
            ...baseFields,
            id: containerTextId,
            x: bounds.x + padX,
            y: bounds.y + padY + topOffset,
            width: textW,
            height: textH,
            angle: bounds.angle,
            type: "text",
            text: fullPlainText,
            richText,
            fontSize: 14,
            fontFamily: mapMiroFontFamily(item.style?.fontFamily),
            textAlign: "left",
            verticalAlign: "top",
            strokeColor: "#1e1e1e",
            backgroundColor: "transparent",
            containerId: id,
            groupIds: cardGroupIds,
            autoResize: false,
            lineHeight: 1.3,
            _isCard: true,
          });
        }

        // Render status pill if present
        if (statusText) {
          const pillW = Math.min(
            bounds.width - padX * 2,
            Math.max(40, statusText.length * 8 + 16),
          );
          const pillH = 18;
          const pillX = bounds.x + padX;
          const pillY = bounds.y + bounds.height - padY - pillH;

          elements.push({
            ...baseFields,
            id: `${id}_status_bg`,
            x: pillX,
            y: pillY,
            width: pillW,
            height: pillH,
            angle: bounds.angle,
            type: "rectangle",
            backgroundColor: "#f0f2f5",
            strokeColor: "#d0d4dc",
            strokeWidth: 1,
            roundness: { type: 3 },
            groupIds: cardGroupIds,
            boundElements: [{ id: `${id}_status_text`, type: "text" }],
            _isCard: true,
          });

          elements.push({
            ...baseFields,
            id: `${id}_status_text`,
            x: pillX,
            y: pillY + 2,
            width: pillW,
            height: pillH - 4,
            angle: bounds.angle,
            type: "text",
            text: statusText.toUpperCase(),
            richText: miroHtmlToProseMirror(statusText.toUpperCase()),
            fontSize: 9,
            fontFamily: DEFAULT_FONT_FAMILY,
            textAlign: "center",
            verticalAlign: "middle",
            strokeColor: "#596780",
            backgroundColor: "transparent",
            containerId: `${id}_status_bg`,
            groupIds: cardGroupIds,
            autoResize: false,
            lineHeight: 1.2,
            _isCard: true,
          });
        }
        break;
      }

      case "embed": {
        itemCounts.embeds++;
        itemCounts.total++;
        /*
         * A Miro embed carries a live-preview URL. Firo renders live embeds
         * only for its whitelisted embeddable domains, and board embeds are
         * usually arbitrary sites, so the faithful conversion is a rectangle
         * that keeps the geometry, carries the URL as its link, and shows the
         * URL's host as its label - with a warning, so nothing is silently
         * dropped or silently approximated.
         */
        const embedUrl = String(item.url ?? item.data?.url ?? "");
        let embedHost = "";
        try {
          embedHost = new URL(embedUrl).hostname.replace(/^www\./, "");
        } catch {
          embedHost = embedUrl;
        }

        const embedTextId = `${id}_text`;
        const embedBound: { id: string; type: "text" }[] = [];
        if (embedHost) {
          embedBound.push({ id: embedTextId, type: "text" });
        }

        elements.push({
          ...baseFields,
          ...bounds,
          type: "rectangle",
          backgroundColor: "transparent",
          strokeColor: "#868e96",
          strokeStyle: "dashed",
          roundness: { type: 3 },
          boundElements: embedBound,
          link: embedUrl || null,
        });

        if (embedHost) {
          elements.push({
            ...baseFields,
            id: embedTextId,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            angle: bounds.angle,
            type: "text",
            text: embedHost,
            richText: miroHtmlToProseMirror(embedHost),
            fontSize: 14,
            fontFamily: DEFAULT_FONT_FAMILY,
            textAlign: "center",
            verticalAlign: "middle",
            backgroundColor: "transparent",
            strokeColor: "#868e96",
            containerId: id,
            autoResize: true,
            lineHeight: 1.25,
          });
        }

        warnings.push(
          `Miro embed converted to a linked placeholder rectangle (live embed rendering is limited to whitelisted domains) (id: ${id})`,
        );
        break;
      }

      case "group":
        /*
         * No element: the group is preserved as `miro_group_*` membership on
         * each member element, which is how Firo models grouping.
         */
        break;

      default:
        warnings.push(`Unsupported Miro item type "${item.type}" (id: ${id})`);
    }
  }

  // --------------------------------------------------------------------------
  // Pass 5: Z-Order sorting
  // Stratified rendering layers:
  // - Outer frames / sections (background, depth 0)
  // - Nested frames / sections (depth 1, 2, ...)
  // - Shapes & closed polygon loops (layer 10)
  // - Images (layer 20)
  // - Cards (layer 25)
  // - Stickies (layer 30)
  // - Freehand drawings (layer 35)
  // - Standalone text (layer 40)
  // - Connectors, lines, and their bound labels (layer 50)
  // Elements on the same layer retain their natural relative order from the Miro export.
  // --------------------------------------------------------------------------
  const getLayerRank = (el: Record<string, unknown>): number => {
    if (el.type === "frame") {
      return 0;
    }
    if ((el as any)._isCard) {
      return 25;
    }
    if (
      el.type === "rectangle" ||
      el.type === "ellipse" ||
      el.type === "diamond" ||
      (el.type === "line" && (el as any).isPathALoop)
    ) {
      return 10;
    }
    if (el.type === "image") {
      return 20;
    }
    if (el.type === "stickynote") {
      return 30;
    }
    if (el.type === "freedraw") {
      return 35;
    }
    if (el.type === "text") {
      return el.containerId ? 50 : 40;
    }
    if (el.type === "arrow" || el.type === "line") {
      return 50;
    }
    return 35;
  };

  elements.sort((a, b) => {
    const rankA = getLayerRank(a);
    const rankB = getLayerRank(b);

    if (rankA !== rankB) {
      return rankA - rankB;
    }

    // When both are frames, order by container nesting depth
    if (a.type === "frame" && b.type === "frame") {
      const depthA = getContainerDepth(String(a.id));
      const depthB = getContainerDepth(String(b.id));
      if (depthA !== depthB) {
        return depthA - depthB;
      }
    }

    // Preserve original Miro file index for stable ordering
    const idxA = a._miroIndex ?? 0;
    const idxB = b._miroIndex ?? 0;
    return idxA - idxB;
  });

  // Clean up internal _miroIndex and _isCard properties
  for (const el of elements) {
    delete el._miroIndex;
    delete el._isCard;
  }

  // Drop connector bindings whose target never made it into the output
  // (unsupported or dropped item types). The endpoint geometry above was
  // already resolved against the target's own bounds, so the arrow still
  // points where the item was; only the live binding dangles, and a dangling
  // binding is silently repaired away by the editor on load - better to drop
  // it here with a warning than to let that happen unrecorded.
  const emittedIds = new Set(elements.map((el) => String(el.id)));
  let unboundEndpoints = 0;
  for (const el of elements) {
    if (el.type !== "arrow" && el.type !== "line") {
      continue;
    }
    const arrow = el as unknown as {
      startBinding?: { elementId: string } | null;
      endBinding?: { elementId: string } | null;
      bindings?: { elementId: string }[];
    };
    const startDropped =
      arrow.startBinding != null &&
      !emittedIds.has(String(arrow.startBinding.elementId));
    const endDropped =
      arrow.endBinding != null &&
      !emittedIds.has(String(arrow.endBinding.elementId));
    if (startDropped) {
      arrow.startBinding = null;
    }
    if (endDropped) {
      arrow.endBinding = null;
    }
    if (arrow.bindings) {
      arrow.bindings = arrow.bindings.filter((b) =>
        emittedIds.has(String(b.elementId)),
      );
    }
    unboundEndpoints += (startDropped ? 1 : 0) + (endDropped ? 1 : 0);
  }
  if (unboundEndpoints > 0) {
    warnings.push(
      `${unboundEndpoints} connector endpoint(s) targeted items not present in the import (unsupported or dropped in this export); endpoint geometry was resolved to the target's last position and the endpoint left unbound.`,
    );
  }

  const elementOrder = elements.map((e) => String(e.id));
  const boardName = options.boardMeta?.name ?? "Imported Miro Board";

  return {
    board: {
      elementSchemaVersion: 1,
      recordSchemaVersion: 1,
      elementOrder,
      elements,
      collections: [],
      records: [],
      meta: {
        name: boardName,
      },
    },
    assetsToPut,
    warnings,
    itemCounts,
  };
};

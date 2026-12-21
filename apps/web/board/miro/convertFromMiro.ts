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
import {
  DEFAULT_FONT_FAMILY,
  FONT_FAMILY,
  getFontString,
  STICKY_NOTE_MAX_FONT_SIZE,
} from "@firo/common";
import { measureText, wrapText } from "@firo/element";
import { hashBytes } from "@firo/doc";

import type { FontFamilyValues } from "@firo/element/types";

import { miroHtmlToProseMirror } from "./htmlToProseMirror";
import { miroMarkdownToProseMirror } from "./markdownToProseMirror";
import { decodeHtmlEntities, miroHtmlToPlainText } from "./htmlToText";
import { convertHeicToPng, isHeicBytes } from "./heicConvert";

import type {
  MiroBoardMeta,
  MiroCaption,
  MiroCapturedDoc,
  MiroCapturedTable,
  MiroConnectorEndpoint,
  MiroImportReport,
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
    // Miro's default sticky note / shape font is Open Sans (not Nunito).
    return FONT_FAMILY["Open Sans"];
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

/**
 * Fast byte sequence search in a Uint8Array.
 */
export const indexOfBytes = (
  haystack: Uint8Array,
  needle: readonly number[],
): number => {
  const nLen = needle.length;
  const limit = haystack.length - nLen;
  for (let i = 0; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      return i;
    }
  }
  return -1;
};

/**
 * Sniffs image pixel dimensions and aspect ratio from binary headers
 * without external dependencies. Supports PNG, JPEG, GIF, WebP, SVG, and HEIC (ispe box).
 */
export const sniffImageDimensions = (
  bytes: Uint8Array,
): { width: number; height: number; aspectRatio: number } | null => {
  if (bytes.length < 16) {
    return null;
  }

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes.length >= 24
  ) {
    const width =
      ((bytes[16] << 24) >>> 0) +
      (bytes[17] << 16) +
      (bytes[18] << 8) +
      bytes[19];
    const height =
      ((bytes[20] << 24) >>> 0) +
      (bytes[21] << 16) +
      (bytes[22] << 8) +
      bytes[23];
    if (width > 0 && height > 0) {
      return { width, height, aspectRatio: width / height };
    }
  }

  // 2. GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes.length >= 10
  ) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    if (width > 0 && height > 0) {
      return { width, height, aspectRatio: width / height };
    }
  }

  // 3. JPEG: FF D8
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset < bytes.length - 9) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = bytes[offset + 1];
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        if (width > 0 && height > 0) {
          return { width, height, aspectRatio: width / height };
        }
      }
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      offset += 2 + length;
    }
  }

  // 4. WebP: RIFF ... WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes.length >= 30 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    // VP8 lossy
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x20
    ) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: width / height };
      }
    }
    // VP8L lossless
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x4c &&
      bytes.length >= 25
    ) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: width / height };
      }
    }
    // VP8X extended
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x58 &&
      bytes.length >= 30
    ) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: width / height };
      }
    }
  }

  // 5. HEIC / AVIF: ISO BMFF with 'ispe' box
  const ispeIndex = indexOfBytes(bytes, [0x69, 0x73, 0x70, 0x65]);
  if (ispeIndex >= 0 && ispeIndex + 16 <= bytes.length) {
    const width =
      ((bytes[ispeIndex + 8] << 24) >>> 0) +
      (bytes[ispeIndex + 9] << 16) +
      (bytes[ispeIndex + 10] << 8) +
      bytes[ispeIndex + 11];
    const height =
      ((bytes[ispeIndex + 12] << 24) >>> 0) +
      (bytes[ispeIndex + 13] << 16) +
      (bytes[ispeIndex + 14] << 8) +
      bytes[ispeIndex + 15];
    if (width > 0 && height > 0) {
      return { width, height, aspectRatio: width / height };
    }
  }

  // 6. SVG: check first 2KB for width/height or viewBox
  const preview = new TextDecoder().decode(bytes.slice(0, 2048));
  if (preview.includes("<svg")) {
    const widthMatch = preview.match(/\bwidth=["']?(\d+(?:\.\d+)?)/i);
    const heightMatch = preview.match(/\bheight=["']?(\d+(?:\.\d+)?)/i);
    if (widthMatch && heightMatch) {
      const width = parseFloat(widthMatch[1]);
      const height = parseFloat(heightMatch[1]);
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: width / height };
      }
    }
    const viewBoxMatch = preview.match(
      /\bviewBox=["']?[^"'\d]*\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/i,
    );
    if (viewBoxMatch) {
      const width = parseFloat(viewBoxMatch[1]);
      const height = parseFloat(viewBoxMatch[2]);
      if (width > 0 && height > 0) {
        return { width, height, aspectRatio: width / height };
      }
    }
  }

  return null;
};

const MIRO_COLOR_MAP: Readonly<Record<string, string>> = {
  // Sampled from Miro's modern sticky note & shape rendering
  light_yellow: "#fff7a1",
  yellow: "#ffdf5e",
  orange: "#ffbb66",
  light_green: "#d5f692",
  green: "#8fd14f",
  dark_green: "#65e091",
  cyan: "#9bf0e9",
  blue: "#6cc4ff",
  dark_blue: "#8bd3f7",
  violet: "#bea9f8",
  magenta: "#ea7ae5",
  pink: "#f497c1",
  light_pink: "#f8b3e0",
  red: "#ff8787",
  gray: "#eaecef",
  light_gray: "#f5f6f8",
  black: "#1a1a1a",
  white: "#ffffff",
  transparent: "transparent",
};

/**
 * Converts a hex or named color to an RGBA string when a fractional opacity is provided.
 */
export const applyMiroOpacity = (
  color: string,
  opacity: number | string | undefined,
): string => {
  if (opacity == null || opacity === "" || color === "transparent") {
    return color;
  }
  const op = Number(opacity);
  if (!Number.isFinite(op) || op >= 1) {
    return color;
  }
  const cleanHex = color.replace("#", "").trim();
  if (cleanHex.length === 6) {
    const r = parseInt(cleanHex.slice(0, 2), 16);
    const g = parseInt(cleanHex.slice(2, 4), 16);
    const b = parseInt(cleanHex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, op))})`;
  }
  return color;
};

/** Normalize a Miro color string (name or hex) to a CSS hex/string. */
export const normalizeMiroColor = (
  color: string | undefined,
  defaultColor = "transparent",
  opacity?: number | string,
): string => {
  let resolved = defaultColor;
  if (color) {
    const lower = color.toLowerCase().trim();
    if (lower in MIRO_COLOR_MAP) {
      resolved = MIRO_COLOR_MAP[lower];
    } else if (
      lower.startsWith("#") &&
      lower.length === 9 &&
      lower.endsWith("00")
    ) {
      resolved = "transparent";
    } else if (lower.startsWith("#") || lower.startsWith("rgb")) {
      resolved = lower;
    }
  }
  return applyMiroOpacity(resolved, opacity);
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
    case "flowchartinputoutput":
    case "flowchartdata": {
      const skew = w * 0.2;
      return [
        [skew, 0],
        [w, 0],
        [w - skew, h],
        [0, h],
        [skew, 0],
      ];
    }
    case "flowchartpreparation": {
      const inset = Math.min(w * 0.2, h * 0.5);
      return [
        [inset, 0],
        [w - inset, 0],
        [w, h * 0.5],
        [w - inset, h],
        [inset, h],
        [0, h * 0.5],
        [inset, 0],
      ];
    }
    case "flowchartdocument": {
      const wave = h * 0.15;
      return [
        [0, 0],
        [w, 0],
        [w, h - wave],
        [w * 0.5, h],
        [0, h - wave],
        [0, 0],
      ];
    }
    case "flowchartdelay": {
      const curve = Math.min(w * 0.3, h * 0.5);
      return [
        [0, 0],
        [w - curve, 0],
        [w, h * 0.5],
        [w - curve, h],
        [0, h],
        [0, 0],
      ];
    }
    case "flowchartdisplay": {
      const pt = Math.min(w * 0.25, h * 0.5);
      return [
        [pt, 0],
        [w - pt, 0],
        [w, h * 0.5],
        [w - pt, h],
        [0, h * 0.5],
        [pt, 0],
      ];
    }
    case "cloud": {
      return [
        [w * 0.2, h * 0.2],
        [w * 0.5, 0],
        [w * 0.8, h * 0.2],
        [w, h * 0.5],
        [w * 0.8, h * 0.8],
        [w * 0.5, h],
        [w * 0.2, h * 0.8],
        [0, h * 0.5],
        [w * 0.2, h * 0.2],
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
    case "rounded_stealth":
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
  importReport?: MiroImportReport;
}

export interface ConvertMiroOptions {
  boardMeta?: MiroBoardMeta;
  resources?: MiroResourceMeta[];
  mediaFiles?: ReadonlyMap<string, Uint8Array>;
  /**
   * Opt-in legacy fallback that guesses unmatched images by aspect ratio and
   * chronological order. Disabled by default so images are never silently swapped.
   */
  allowHeuristicMediaMatch?: boolean;
  /** True when the source JSON was a bare array rather than a v1 companion envelope. */
  usedLegacyArrayFormat?: boolean;
  /** Rendered Miro Doc content captured from the browser DOM (no API). */
  capturedDocs?: readonly MiroCapturedDoc[];
  /** Rendered Miro Table content captured from the browser DOM (no API). */
  capturedTables?: readonly MiroCapturedTable[];
}

export const convertMiroItemsToFiro = async (
  rawItems: readonly MiroItem[],
  options: ConvertMiroOptions = {},
): Promise<MiroConversionResult> => {
  const warnings: string[] = [];

  // Merge DOM-captured Docs & Tables (from companion bookmarklet) before Pass 1
  // so matched items render at their exact board coordinates and unmatched ones
  // reuse the existing doc_format / table converters below the board.
  const capturedDocs = options.capturedDocs ?? [];
  const capturedTables = options.capturedTables ?? [];
  let items: readonly MiroItem[] = rawItems;

  if (capturedDocs.length > 0 || capturedTables.length > 0) {
    const cloned = rawItems.map((it) => ({ ...it }));
    const idxById = new Map<string, number>();
    let minX = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < cloned.length; i++) {
      const it = cloned[i];
      if (it.id != null) {
        idxById.set(String(it.id), i);
      }
      const x = Number(it.position?.x ?? it.x);
      const y = Number(it.position?.y ?? it.y);
      const h = Number(it.geometry?.height ?? it.height ?? 0);
      if (Number.isFinite(x)) {
        minX = Math.min(minX, x);
      }
      if (Number.isFinite(y)) {
        maxY = Math.max(maxY, y + (Number.isFinite(h) ? h / 2 : 0));
      }
    }
    const baseStartX = Number.isFinite(minX) ? minX : 0;
    let nextX = baseStartX;
    const stripY = Number.isFinite(maxY) ? maxY + 240 : 0;

    const buildTableData = (tbl: MiroCapturedTable) => {
      const numRows = tbl.rows.length;
      const numCols = Math.max(
        1,
        ...tbl.rows.map((r) => (Array.isArray(r) ? r.length : 0)),
      );
      const cells: MiroTableCell[] = [];
      for (let r = 0; r < numRows; r++) {
        const row = tbl.rows[r] ?? [];
        for (let c = 0; c < numCols; c++) {
          cells.push({
            row: r,
            column: c,
            content: String(row[c] ?? ""),
            style:
              tbl.headerRow && r === 0
                ? { fillColor: "#f1f3f5", color: "#1a1a1a" }
                : undefined,
          });
        }
      }
      return { numRows, numCols, cells };
    };

    for (let dIdx = 0; dIdx < capturedDocs.length; dIdx++) {
      const doc = capturedDocs[dIdx];
      if (!doc || (!doc.html && !doc.plainText)) {
        continue;
      }
      const content = doc.html || doc.plainText || "";
      const contentType = doc.html ? "html" : "markdown";
      const matchIdx =
        doc.widgetId && idxById.has(String(doc.widgetId))
          ? idxById.get(String(doc.widgetId))!
          : -1;
      if (
        matchIdx >= 0 &&
        (cloned[matchIdx].type === "unsupported" ||
          cloned[matchIdx].type === "doc_format")
      ) {
        const target = cloned[matchIdx];
        cloned[matchIdx] = {
          ...target,
          type: "doc_format",
          data: {
            ...(target.data ?? {}),
            contentType,
            content,
            ...(doc.title ? { title: doc.title } : {}),
          },
        };
      } else {
        const width = 920;
        const textLen = (doc.plainText ?? doc.html).length;
        const height = Math.max(
          420,
          Math.min(2400, 220 + Math.ceil(textLen / 55) * 28),
        );
        cloned.push({
          id: doc.id || `captured_doc_${dIdx + 1}`,
          type: "doc_format",
          x: nextX + width / 2,
          y: stripY + height / 2,
          width,
          height,
          data: {
            contentType,
            content,
            ...(doc.title ? { title: doc.title } : {}),
          },
        });
        nextX += width + 80;
        warnings.push(
          `Placed DOM-captured Miro Doc "${
            doc.title || doc.id || dIdx + 1
          }" below board content (no matching widget ID).`,
        );
      }
    }

    for (let tIdx = 0; tIdx < capturedTables.length; tIdx++) {
      const tbl = capturedTables[tIdx];
      if (!tbl || !Array.isArray(tbl.rows) || tbl.rows.length === 0) {
        continue;
      }
      const { numRows, numCols, cells } = buildTableData(tbl);
      const matchIdx =
        tbl.widgetId && idxById.has(String(tbl.widgetId))
          ? idxById.get(String(tbl.widgetId))!
          : -1;
      if (
        matchIdx >= 0 &&
        (cloned[matchIdx].type === "table" ||
          cloned[matchIdx].type === "matrix" ||
          cloned[matchIdx].type === "unsupported")
      ) {
        const target = cloned[matchIdx];
        cloned[matchIdx] = {
          ...target,
          type: "table",
          data: {
            ...(target.data ?? {}),
            rows: numRows,
            columns: numCols,
            cells,
          },
        };
      } else {
        const width = Math.max(360, numCols * 220);
        const height = Math.max(120, numRows * 56);
        cloned.push({
          id: tbl.id || `captured_table_${tIdx + 1}`,
          type: "table",
          x: nextX + width / 2,
          y: stripY + height / 2,
          width,
          height,
          data: {
            rows: numRows,
            columns: numCols,
            cells,
          },
        });
        nextX += width + 80;
        warnings.push(
          `Placed DOM-captured Miro Table "${
            tbl.title || tbl.id || tIdx + 1
          }" below board content (no matching widget ID).`,
        );
      }
    }

    items = cloned;
  }
  const elements: (Record<string, unknown> & {
    _miroIndex?: number;
    _isCard?: boolean;
  })[] = [];
  const assetsToPut = new Map<string, ConvertedAsset>();
  const heicConvertCache = new Map<
    string,
    { bytes: Uint8Array; mimeType: string; hash: string } | null
  >();
  const importReport: MiroImportReport = {
    totalItems: items.length,
    mediaTotal: 0,
    mediaMatchedByHash: 0,
    mediaMatchedByIdOrName: 0,
    mediaMatchedByHeuristic: 0,
    mediaUnmatched: 0,
    mediaUnmatchedIds: [],
    heicTotal: 0,
    heicConverted: 0,
    heicUnsupported: 0,
    documentPlaceholders: 0,
    docsImported: 0,
    stubItemsByType: {},
    usedLegacyArrayFormat: Boolean(options.usedLegacyArrayFormat),
    warnings,
  };
  const allowHeuristic = options.allowHeuristicMediaMatch === true;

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
  const hashByBytes = new WeakMap<Uint8Array, string>();
  const hashMediaBytes = async (bytes: Uint8Array): Promise<string> => {
    const cached = hashByBytes.get(bytes);
    if (cached) {
      return cached;
    }
    const buffer =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : (bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer);
    const hash = await hashBytes(buffer);
    hashByBytes.set(bytes, hash);
    return hash;
  };

  interface MediaMetadata {
    entry: { bytes: Uint8Array; ext: string };
    rawFilename: string;
    cleanFilename: string;
    resourceIdNum: number;
    resourceIdStr: string;
    dimensions: { width: number; height: number; aspectRatio: number } | null;
  }
  const mediaMetadataList: MediaMetadata[] = [];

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
      mediaByHash.set(await hashMediaBytes(bytes), mediaEntry);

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

      const digitMatchesAll = cleanFilename.match(/\d{5,25}/g);
      const resourceIdStr = digitMatchesAll ? digitMatchesAll[0] : "";
      const resourceIdNum = digitMatchesAll
        ? parseInt(digitMatchesAll[0].slice(-14), 10)
        : 0;
      const dimensions = sniffImageDimensions(bytes);
      mediaMetadataList.push({
        entry: mediaEntry,
        rawFilename,
        cleanFilename,
        resourceIdNum,
        resourceIdStr,
        dimensions,
      });
    }

    mediaMetadataList.sort((a, b) => a.resourceIdNum - b.resourceIdNum);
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
  // Smart Heuristic Correlation for Image & Document items
  // When Miro Web SDK exports widget IDs without resource IDs or SHA hashes,
  // correlate image/document items with RTB archive media files by aspect ratio
  // and chronological sequence order.
  // --------------------------------------------------------------------------
  const correlatedMediaByItemId = new Map<
    string,
    { bytes: Uint8Array; ext: string }
  >();

  if (mediaMetadataList.length > 0) {
    const mediaItems = items
      .filter((it) => it.type === "image" || it.type === "document")
      .map((it, originalIdx) => {
        const itId = String(it.id || `miro_${originalIdx}`);
        const digitMatch = itId.match(/\d{5,25}/);
        const idNum = digitMatch
          ? parseInt(digitMatch[0].slice(-14), 10)
          : originalIdx;
        const b = itemBoundsMap.get(itId) ?? { width: 150, height: 150 };
        const ar = b.height > 0 ? b.width / b.height : 1;
        return {
          item: it,
          id: itId,
          idNum,
          originalIdx,
          width: b.width,
          height: b.height,
          aspectRatio: ar,
        };
      });
    mediaItems.sort((a, b) => a.idNum - b.idNum);

    const usedMediaEntries = new Set<{ bytes: Uint8Array; ext: string }>();
    const mediaByGeometryKey = new Map<
      string,
      { bytes: Uint8Array; ext: string }
    >();

    // Pass A: Direct matches
    for (const mItem of mediaItems) {
      const it = mItem.item;
      const itId = mItem.id;
      const mediaHash =
        typeof it.mediaSha256 === "string"
          ? it.mediaSha256.toLowerCase().trim()
          : "";
      if (mediaHash) {
        if (mediaByHash.has(mediaHash)) {
          const directMatch = mediaByHash.get(mediaHash)!;
          correlatedMediaByItemId.set(itId, directMatch);
          usedMediaEntries.add(directMatch);
          const geoKey = `${mItem.width.toFixed(1)}x${mItem.height.toFixed(1)}`;
          mediaByGeometryKey.set(geoKey, directMatch);
        }
        // Crucial: explicit SHA-256 hash was provided.
        // If it did not match, do NOT fall back to filenames or guesses for this item!
        continue;
      }

      let directMatch: { bytes: Uint8Array; ext: string } | undefined;
      const explicitResId = String(it.resourceId ?? it.data?.resourceId ?? "");
      if (explicitResId && mediaByResourceId.has(explicitResId)) {
        directMatch = mediaByResourceId.get(explicitResId);
      }
      const url = String(
        it.url ??
          it.data?.url ??
          it.data?.imageUrl ??
          it.data?.previewUrl ??
          "",
      );
      if (!directMatch && url) {
        const resMatch =
          url.match(/\/resources\/([a-zA-Z0-9_-]+)/) ||
          url.match(/\/(\d{15,22})/);
        if (resMatch && mediaByResourceId.has(resMatch[1])) {
          directMatch = mediaByResourceId.get(resMatch[1]);
        }
        if (!directMatch) {
          const urlFileName = url
            .split("/")
            .pop()
            ?.split("?")[0]
            ?.toLowerCase();
          if (urlFileName && mediaByFilename.has(urlFileName)) {
            directMatch = mediaByFilename.get(urlFileName);
          }
        }
      }
      const title = String(
        it.title ?? it.data?.title ?? it.data?.name ?? it.name ?? "",
      )
        .toLowerCase()
        .trim();
      if (!directMatch && title) {
        if (resourceIdByName.has(title)) {
          const resId = resourceIdByName.get(title);
          if (resId && mediaByResourceId.has(resId)) {
            directMatch = mediaByResourceId.get(resId);
          }
        } else if (mediaByFilename.has(title)) {
          directMatch = mediaByFilename.get(title);
        }
      }
      if (!directMatch && mediaByResourceId.has(itId)) {
        directMatch = mediaByResourceId.get(itId);
      }

      if (directMatch) {
        correlatedMediaByItemId.set(itId, directMatch);
        usedMediaEntries.add(directMatch);
        const geoKey = `${mItem.width.toFixed(1)}x${mItem.height.toFixed(1)}`;
        mediaByGeometryKey.set(geoKey, directMatch);
      }
    }

    // Pass B: Aspect Ratio + Chronological Percentile Matching
    // Strictly opt-in via allowHeuristicMediaMatch so images are never silently swapped.
    if (allowHeuristic) {
      for (let idx = 0; idx < mediaItems.length; idx++) {
        const mItem = mediaItems[idx];
        if (correlatedMediaByItemId.has(mItem.id)) {
          continue;
        }
        // If item had explicit mediaSha256, skip it (it was handled in Pass A)
        if (
          typeof mItem.item.mediaSha256 === "string" &&
          mItem.item.mediaSha256.trim()
        ) {
          continue;
        }
        const geoKey = `${mItem.width.toFixed(1)}x${mItem.height.toFixed(1)}`;
        if (mediaByGeometryKey.has(geoKey)) {
          correlatedMediaByItemId.set(
            mItem.id,
            mediaByGeometryKey.get(geoKey)!,
          );
          continue;
        }

        const itemPercentile =
          mediaItems.length > 1 ? idx / (mediaItems.length - 1) : 0;
        const targetAr = mItem.aspectRatio;

        let candidates = mediaMetadataList.filter((m) => {
          if (!m.dimensions) {
            return false;
          }
          const diff = Math.abs(m.dimensions.aspectRatio - targetAr) / targetAr;
          return diff < 0.015;
        });

        if (candidates.length === 0) {
          candidates = mediaMetadataList.filter((m) => {
            if (!m.dimensions) {
              return false;
            }
            const diff =
              Math.abs(m.dimensions.aspectRatio - targetAr) / targetAr;
            return diff < 0.12;
          });
        }

        if (candidates.length === 1) {
          const chosen = candidates[0].entry;
          correlatedMediaByItemId.set(mItem.id, chosen);
          usedMediaEntries.add(chosen);
          mediaByGeometryKey.set(geoKey, chosen);
        } else if (candidates.length > 1) {
          const unused = candidates.filter(
            (c) => !usedMediaEntries.has(c.entry),
          );
          const pool = unused.length > 0 ? unused : candidates;
          let best = pool[0];
          let bestDist = Infinity;
          for (const cand of pool) {
            const candIdx = mediaMetadataList.indexOf(cand);
            const candPercentile =
              mediaMetadataList.length > 1
                ? candIdx / (mediaMetadataList.length - 1)
                : 0;
            const dist = Math.abs(candPercentile - itemPercentile);
            if (dist < bestDist) {
              bestDist = dist;
              best = cand;
            }
          }
          const chosen = best.entry;
          correlatedMediaByItemId.set(mItem.id, chosen);
          usedMediaEntries.add(chosen);
          mediaByGeometryKey.set(geoKey, chosen);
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
      // Element-level opacity applies to fill, stroke, AND text in Firo.
      // Miro's fillOpacity only affects the background fill color, so keep
      // element opacity at 100 and pass fillOpacity to normalizeMiroColor.
      opacity: 100,
      roughness: 0,
      strokeWidth:
        item.style?.borderWidth != null &&
        Number.isFinite(Number(item.style.borderWidth))
          ? Number(item.style.borderWidth)
          : 1,
      strokeStyle:
        item.style?.borderStyle === "dashed"
          ? "dashed"
          : item.style?.borderStyle === "dotted"
          ? "dotted"
          : "solid",
      fillStyle: "solid",
      created: Date.now(),
      updated: Date.now(),
      _miroIndex:
        typeof item.exportIndex === "number" &&
        Number.isFinite(item.exportIndex)
          ? item.exportIndex
          : i,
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
        let isAuto = false;
        if (Number.isFinite(rawFontSize) && rawFontSize > 0) {
          fontSize = rawFontSize;
        } else {
          isAuto = true;
          // Smooth area-proportional initial font estimator matching Miro's dynamic typography
          const area = bounds.width * bounds.height;
          const densityRatio = area / Math.max(1, text.length * 1.2);
          const maxAllowed = Math.min(
            STICKY_NOTE_MAX_FONT_SIZE,
            Math.max(36, Math.round(bounds.height * 0.25)),
          );
          fontSize = Math.max(
            12,
            Math.min(maxAllowed, Math.round(Math.sqrt(densityRatio))),
          );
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
          customData: {
            ...((item.customData as object) || {}),
            autoFontSize: isAuto,
          },
        });
        break;
      }

      case "stencil": {
        itemCounts.shapes++;
        itemCounts.total++;
        const shapeType = String(
          item.data?.shape ?? item.shape ?? "rectangle",
        ).toLowerCase();
        let firoType: "rectangle" | "ellipse" | "diamond" = "rectangle";
        let roundness: { type: number } | null = null;
        if (
          shapeType === "decision" ||
          shapeType === "diamond" ||
          shapeType === "flow_chart_decision"
        ) {
          firoType = "diamond";
        } else if (
          shapeType === "terminal" ||
          shapeType === "start" ||
          shapeType === "end" ||
          shapeType === "flow_chart_terminator" ||
          shapeType === "round_rectangle"
        ) {
          firoType = "rectangle";
          roundness = { type: 3 };
        }

        const bg = normalizeMiroColor(
          item.style?.fillColor,
          "#ffffff",
          item.style?.fillOpacity,
        );
        const stroke = normalizeMiroColor(
          item.style?.borderColor,
          "#1e1e1e",
          item.style?.borderOpacity,
        );
        const rawContent = item.data?.content ?? item.content;
        const contentText = miroHtmlToPlainText(rawContent);
        const richText = miroHtmlToProseMirror(rawContent);

        const boundElements: { id: string; type: "text" }[] = [];
        const textId = `${id}_text`;
        if (contentText) {
          boundElements.push({ id: textId, type: "text" });
        }

        elements.push({
          ...baseFields,
          ...bounds,
          id,
          type: firoType,
          backgroundColor: bg,
          strokeColor: stroke,
          roundness,
          boundElements,
        });

        if (contentText) {
          const textColor = item.style?.color
            ? normalizeMiroColor(item.style.color, "#1e1e1e")
            : getContrastingTextColor(bg);
          const rawFontSize = Number(item.style?.fontSize ?? item.fontSize);
          const fontSize =
            Number.isFinite(rawFontSize) && rawFontSize > 0 ? rawFontSize : 14;

          elements.push({
            ...baseFields,
            id: textId,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            angle: bounds.angle,
            type: "text",
            text: contentText,
            richText,
            fontSize,
            fontFamily: DEFAULT_FONT_FAMILY,
            textAlign: (item.style?.textAlign as any) ?? "center",
            verticalAlign: "middle",
            backgroundColor: "transparent",
            strokeColor: textColor,
            containerId: id,
            autoResize: true,
            lineHeight: 1.25,
          });
        }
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

        const bg = normalizeMiroColor(
          item.style?.fillColor,
          "transparent",
          item.style?.fillOpacity,
        );
        const stroke = normalizeMiroColor(
          item.style?.borderColor,
          "#1e1e1e",
          item.style?.borderOpacity,
        );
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
            strokeWidth: baseFields.strokeWidth,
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
          } else if (
            shapeType === "rhombus" ||
            shapeType === "diamond" ||
            shapeType === "flow_chart_decision" ||
            shapeType === "flowchartdecision" ||
            shapeType === "decision"
          ) {
            firoType = "diamond";
          } else if (
            shapeType === "round_rectangle" ||
            shapeType === "rounded_rectangle" ||
            shapeType === "flow_chart_terminator" ||
            shapeType === "flowchartterminator" ||
            shapeType === "terminator"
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

      case "table_text": {
        itemCounts.total++;
        const rawContent = item.data?.content ?? item.content;
        const plainText = miroHtmlToPlainText(rawContent);
        if (!plainText) {
          break;
        }
        const richText = miroHtmlToProseMirror(rawContent);
        const textColor = item.style?.color
          ? normalizeMiroColor(item.style.color, "#1e1e1e")
          : "#1e1e1e";
        const rawFontSize = Number(item.style?.fontSize ?? item.fontSize);
        const fontSize =
          Number.isFinite(rawFontSize) && rawFontSize > 0 ? rawFontSize : 14;

        elements.push({
          ...baseFields,
          ...bounds,
          id,
          type: "text",
          text: plainText,
          richText,
          fontSize,
          fontFamily: DEFAULT_FONT_FAMILY,
          textAlign: (item.style?.textAlign as any) ?? "left",
          verticalAlign: (item.style?.textAlignVertical as any) ?? "middle",
          backgroundColor: "transparent",
          strokeColor: textColor,
          containerId: item.parentId ?? null,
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
              strokeColor: "#b0b5bd",
              strokeWidth: bounds.width > 1000 ? 2 : 1,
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

        const hasStartAnchor = Boolean(
          sp || (startItemId && itemBoundsMap.has(String(startItemId))),
        );
        const hasEndAnchor = Boolean(
          ep || (endItemId && itemBoundsMap.has(String(endItemId))),
        );
        const hasOwnCoords =
          (item.x != null && item.y != null) ||
          (item.position?.x != null && item.position?.y != null);

        // Skip completely unanchored connectors with no coordinates
        if (!hasStartAnchor && !hasEndAnchor && !hasOwnCoords) {
          warnings.push(
            `Skipped unanchored connector with no coordinates (id: ${id})`,
          );
          break;
        }

        // Single-ended connector with null x/y (e.g. Miro arrow dangling below a table):
        // derive the free endpoint along the snapTo direction instead of falling back to (0, 0).
        if (hasStartAnchor && !hasEndAnchor && !hasOwnCoords) {
          const snap = String(item.start?.snapTo ?? "").toLowerCase();
          const lenW = Math.max(40, Number(item.width) || 0);
          const lenH = Math.max(40, Number(item.height) || 0);
          if (snap === "bottom") {
            endX = startX;
            endY = startY + lenH;
          } else if (snap === "top") {
            endX = startX;
            endY = startY - lenH;
          } else if (snap === "right") {
            endX = startX + lenW;
            endY = startY;
          } else if (snap === "left") {
            endX = startX - lenW;
            endY = startY;
          } else {
            endX = startX;
            endY = startY + lenH;
          }
        } else if (!hasStartAnchor && hasEndAnchor && !hasOwnCoords) {
          const snap = String(item.end?.snapTo ?? "").toLowerCase();
          const lenW = Math.max(40, Number(item.width) || 0);
          const lenH = Math.max(40, Number(item.height) || 0);
          if (snap === "bottom") {
            startX = endX;
            startY = endY + lenH;
          } else if (snap === "top") {
            startX = endX;
            startY = endY - lenH;
          } else if (snap === "right") {
            startX = endX + lenW;
            startY = endY;
          } else if (snap === "left") {
            startX = endX - lenW;
            startY = endY;
          } else {
            startX = endX;
            startY = endY - lenH;
          }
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
          // Generate true S-curve control points exiting/entering perpendicular
          // to the attached edge (a collinear [dx/2, dy/2] draws a straight line).
          const sPos = item.start?.position;
          const ePos = item.end?.position;
          const startVert =
            startSnap === "top" ||
            startSnap === "bottom" ||
            (!startSnap &&
              sPos &&
              (Math.abs(sPos.y) < 0.05 || Math.abs(sPos.y - 1) < 0.05));
          const endVert =
            endSnap === "top" ||
            endSnap === "bottom" ||
            (!endSnap &&
              ePos &&
              (Math.abs(ePos.y) < 0.05 || Math.abs(ePos.y - 1) < 0.05));
          const isVertical =
            startVert ||
            endVert ||
            (!sPos && !ePos && Math.abs(dy) >= Math.abs(dx));

          if (Math.abs(dx) < 2 || Math.abs(dy) < 2) {
            points = [
              [0, 0],
              [dx, dy],
            ];
          } else if (isVertical) {
            points = [
              [0, 0],
              [0, dy * 0.45],
              [dx, dy * 0.55],
              [dx, dy],
            ];
          } else {
            points = [
              [0, 0],
              [dx * 0.45, 0],
              [dx * 0.55, dy],
              [dx, dy],
            ];
          }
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
        importReport.mediaTotal++;
        let fileId: string | null = null;
        let status: "pending" | "saved" = "pending";

        let matchedMedia: { bytes: Uint8Array; ext: string } | undefined;
        let matchKind: "hash" | "id" | "heuristic" | null = null;

        // A companion export can carry a SHA-256 from Miro image.getFile().
        // That byte identity survives copied boards with remapped item IDs.
        const mediaHash =
          typeof item.mediaSha256 === "string"
            ? item.mediaSha256.toLowerCase()
            : "";
        if (mediaHash) {
          matchedMedia = mediaByHash.get(mediaHash);
          if (matchedMedia) {
            matchKind = "hash";
          }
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
          if (matchedMedia) {
            matchKind = "id";
          }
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
          if (matchedMedia) {
            matchKind = "id";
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
          if (matchedMedia) {
            matchKind = "id";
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
          if (matchedMedia) {
            matchKind = "id";
          }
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
            if (matchedMedia) {
              matchKind = "id";
            }
          }
        }

        // 6. Check correlated media (direct Pass A or opt-in Pass B heuristic)
        if (!matchedMedia && correlatedMediaByItemId.has(id)) {
          matchedMedia = correlatedMediaByItemId.get(id);
          if (matchedMedia) {
            matchKind = allowHeuristic ? "heuristic" : "id";
          }
        }

        // Archive order is not an identity link. Keep unresolved media in its
        // original position without inserting a different image as a guess.
        if (!matchedMedia) {
          importReport.mediaUnmatched++;
          importReport.mediaUnmatchedIds.push(id);
          warnings.push(
            `Image not matched to an archive resource; kept as a pending placeholder (id: ${id})`,
          );
        } else if (matchKind === "hash") {
          importReport.mediaMatchedByHash++;
        } else if (matchKind === "heuristic") {
          importReport.mediaMatchedByHeuristic++;
        } else {
          importReport.mediaMatchedByIdOrName++;
        }

        // Render PDF / document items as crisp, legible placeholder cards.
        const isPdfDocument =
          item.type === "document" || matchedMedia?.ext === "pdf";
        if (isPdfDocument) {
          importReport.documentPlaceholders++;
          const pdfResourceName =
            options.resources?.find(
              (r) => String(r.extension ?? "").toLowerCase() === "pdf",
            )?.name ?? "";
          const rawDocLabel = String(
            item.title ??
              item.data?.title ??
              item.data?.name ??
              pdfResourceName ??
              "PDF Document",
          ).trim();
          const docLabel = rawDocLabel || "PDF Document";
          const textId = `${id}_text`;
          const headerHeight = Math.max(
            48,
            Math.min(180, Math.round(bounds.height * 0.08)),
          );
          const fontSize = Math.max(
            24,
            Math.min(
              72,
              Math.round(Math.min(bounds.width, bounds.height) * 0.045),
            ),
          );
          const docGroupIds = [...itemGroupIds, `miro_pdf_${id}`];
          elements.push({
            ...baseFields,
            ...bounds,
            type: "rectangle",
            backgroundColor: "#ffffff",
            strokeColor: "#c9ced6",
            strokeWidth: Math.max(
              2,
              Math.round(Math.min(bounds.width, bounds.height) * 0.002),
            ),
            roundness: { type: 3 },
            groupIds: docGroupIds,
            boundElements: [{ id: textId, type: "text" }],
          });
          elements.push({
            ...baseFields,
            id: `${id}_header`,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: headerHeight,
            angle: bounds.angle,
            type: "rectangle",
            backgroundColor: "#f0f2f5",
            strokeColor: "#c9ced6",
            strokeWidth: Math.max(
              2,
              Math.round(Math.min(bounds.width, bounds.height) * 0.002),
            ),
            roundness: null,
            groupIds: docGroupIds,
            boundElements: [],
          });
          elements.push({
            ...baseFields,
            id: textId,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            angle: bounds.angle,
            type: "text",
            text: `PDF Document\n${docLabel}`,
            richText: miroHtmlToProseMirror(
              `<p><strong>PDF Document</strong></p><p>${docLabel}</p>`,
            ),
            fontSize,
            fontFamily: DEFAULT_FONT_FAMILY,
            textAlign: "center",
            verticalAlign: "middle",
            backgroundColor: "transparent",
            strokeColor: "#1a1a1a",
            groupIds: docGroupIds,
            containerId: id,
            autoResize: false,
            lineHeight: 1.25,
          });
          break;
        }

        if (matchedMedia) {
          const origHash = await hashMediaBytes(matchedMedia.bytes);
          let finalBytes = matchedMedia.bytes;
          let finalHash = origHash;
          let mimeType =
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
              : "image/png";

          if (isHeicBytes(matchedMedia.bytes, matchedMedia.ext)) {
            importReport.heicTotal++;
            let cached = heicConvertCache.get(origHash);
            if (cached === undefined) {
              const converted = await convertHeicToPng(matchedMedia.bytes);
              if (converted.ok) {
                cached = {
                  bytes: converted.bytes,
                  mimeType: converted.mimeType,
                  hash: await hashMediaBytes(converted.bytes),
                };
                heicConvertCache.set(origHash, cached);
              } else {
                cached = null;
                heicConvertCache.set(origHash, null);
                warnings.push(
                  `HEIC image could not be converted in this browser (id: ${id}): ${converted.detail}`,
                );
              }
            }
            if (cached) {
              finalBytes = cached.bytes;
              mimeType = cached.mimeType;
              finalHash = cached.hash;
              importReport.heicConverted++;
            } else {
              importReport.heicUnsupported++;
            }
          }

          assetsToPut.set(finalHash, {
            hash: finalHash,
            bytes: finalBytes,
            mimeType,
          });
          fileId = finalHash;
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
        const embedUrl = String(item.url ?? item.data?.url ?? "");
        let embedHost = "";
        let embedTitle = String(item.title ?? item.data?.title ?? "").trim();
        try {
          const parsed = new URL(embedUrl);
          embedHost = parsed.hostname.replace(/^www\./, "");
          if (!embedTitle && parsed.hash) {
            const frag = parsed.hash.replace(/^#/, "");
            if (frag) {
              embedTitle = decodeURIComponent(frag).replace(/[_-]+/g, " ");
            }
          }
        } catch {
          embedHost = embedUrl;
        }
        const displayText = embedTitle || embedHost || embedUrl;

        // Emit a single first-class atomic `linkcard` element — never dismantles.
        elements.push({
          ...baseFields,
          ...bounds,
          type: "linkcard",
          url: embedUrl,
          hostname: embedHost || embedUrl,
          title: displayText,
          description: null,
          faviconUrl: null,
          previewImageUrl: null,
          backgroundColor: "#ffffff",
          strokeColor: "#d8dce3",
          strokeWidth: bounds.width > 600 ? 2 : 1,
          strokeStyle: "solid",
          roundness: null,
          roughness: 0,
          boundElements: [],
          link: embedUrl || null,
        });

        warnings.push(
          `Converted embed "${id}" (${embedUrl}) to native linkcard.`,
        );
        break;
      }

      case "doc_format": {
        // Native Miro Doc widget fetched via REST API v2 GET /v2/boards/{id}/docs/{itemId}
        itemCounts.total++;
        importReport.docsImported = (importReport.docsImported ?? 0) + 1;
        const rawDocContent = String(item.data?.content ?? item.content ?? "");
        const contentType = String(
          item.data?.contentType ?? "markdown",
        ).toLowerCase();
        const convertedDoc =
          contentType === "html"
            ? {
                plainText: miroHtmlToPlainText(rawDocContent),
                doc: miroHtmlToProseMirror(rawDocContent),
              }
            : miroMarkdownToProseMirror(rawDocContent);

        const docTextId = `${id}_text`;
        const padX = Math.max(
          24,
          Math.min(80, Math.round(bounds.width * 0.04)),
        );
        const padY = Math.max(
          24,
          Math.min(80, Math.round(bounds.height * 0.03)),
        );
        const textWidth = Math.max(40, bounds.width - padX * 2);
        const fontSize = Math.max(
          14,
          Math.min(28, Math.round(bounds.width / 42)),
        );

        elements.push({
          ...baseFields,
          ...bounds,
          type: "rectangle",
          backgroundColor: "#ffffff",
          strokeColor: "#d0d4dc",
          strokeWidth: 2,
          strokeStyle: "solid",
          roundness: { type: 3 },
          boundElements: convertedDoc.plainText
            ? [{ id: docTextId, type: "text" }]
            : [],
        });

        if (convertedDoc.plainText) {
          const docFont = getFontString({
            fontSize,
            fontFamily: FONT_FAMILY["Open Sans"],
          });
          const wrapped = wrapText(convertedDoc.plainText, docFont, textWidth);
          const metrics = measureText(wrapped, docFont, 1.35 as any);
          elements.push({
            ...baseFields,
            id: docTextId,
            x: bounds.x + padX,
            y: bounds.y + padY,
            width: textWidth,
            height: Math.max(metrics.height, fontSize * 1.5),
            angle: bounds.angle,
            type: "text",
            text: wrapped,
            richText: convertedDoc.doc,
            fontSize,
            fontFamily: FONT_FAMILY["Open Sans"],
            textAlign: "left",
            verticalAlign: "top",
            backgroundColor: "transparent",
            strokeColor: "#1a1a1a",
            containerId: id,
            autoResize: false,
            lineHeight: 1.35,
          });
        }
        break;
      }

      case "unsupported": {
        // Miro Web SDK v2 strips content from Miro Doc / Kanban / app widgets,
        // returning only `type: "unsupported"` with bounding geometry.
        // Render a clean white placeholder card so the layout stays intact.
        importReport.stubItemsByType.unsupported =
          (importReport.stubItemsByType.unsupported ?? 0) + 1;
        if (bounds.width > 0 && bounds.height > 0) {
          itemCounts.total++;
          const isLargeDocLike = Math.min(bounds.width, bounds.height) >= 600;
          const docTextId = `${id}_text`;
          elements.push({
            ...baseFields,
            ...bounds,
            type: "rectangle",
            backgroundColor: "#ffffff",
            strokeColor: "#d0d4dc",
            strokeWidth: isLargeDocLike ? 2 : 1,
            strokeStyle: "solid",
            roundness: { type: 3 },
            boundElements: isLargeDocLike
              ? [{ id: docTextId, type: "text" }]
              : [],
          });
          if (isLargeDocLike) {
            const label =
              "Miro Doc / Widget\n(content not exposed by Miro SDK)";
            const fontSize = Math.max(
              24,
              Math.min(
                72,
                Math.round(Math.min(bounds.width, bounds.height) * 0.035),
              ),
            );
            elements.push({
              ...baseFields,
              id: docTextId,
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
              angle: bounds.angle,
              type: "text",
              text: label,
              richText: miroHtmlToProseMirror(
                `<p><strong>Miro Doc / Widget</strong></p><p>(content not exposed by Miro SDK)</p>`,
              ),
              fontSize,
              fontFamily: FONT_FAMILY["Open Sans"],
              textAlign: "center",
              verticalAlign: "middle",
              backgroundColor: "transparent",
              strokeColor: "#6e7781",
              containerId: id,
              autoResize: false,
              lineHeight: 1.35,
            });
          }
        }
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
  // miro.board.get() returns items interleaved by internal type/ID rather than
  // visual z-order (e.g. Banana Bread images appear at indices 86-88 while the
  // white background shape appears around 170-180, and Big Idea's green BI pill
  // appears at 176 before the white box at 178).
  //
  // Stratified layers + area sorting inside shapes ensure:
  // - Frames render first (outermost first by nesting depth)
  // - Shapes render largest-area-first so background cards NEVER hide nested
  //   shapes/pills/badges sitting inside them
  // - Images render above background shapes (so photos/stickers stay visible)
  // - Stickies, drawings, standalone text, and connectors render above them
  // - Bound labels & polygon companions stay immediately after their container
  // --------------------------------------------------------------------------
  const getLayerRank = (el: Record<string, unknown>): number => {
    if (el.type === "frame") {
      return 0;
    }
    if ((el as any)._isCard || el.type === "linkcard") {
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

  const getArea = (el: Record<string, unknown>): number => {
    const w = typeof el.width === "number" ? el.width : 0;
    const h = typeof el.height === "number" ? el.height : 0;
    return w * h;
  };

  const getSubOrder = (el: Record<string, unknown>): number => {
    const id = String(el.id ?? "");
    if (id.endsWith("_polygon")) {
      return 1;
    }
    if (id.endsWith("_text") && el.containerId) {
      return 2;
    }
    return 0;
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

    // When both are shapes, order largest area first so background cards
    // never cover smaller nested shapes/badges (e.g. the Big Idea BI pill).
    if (rankA === 10 && rankB === 10) {
      const areaDiff = getArea(b) - getArea(a);
      if (Math.abs(areaDiff) > 1) {
        return areaDiff;
      }
    }

    // Preserve Miro export order within the same layer
    const idxA = a._miroIndex ?? 0;
    const idxB = b._miroIndex ?? 0;
    if (idxA !== idxB) {
      return idxA - idxB;
    }

    // Keep container -> companion polygon -> bound text in exact order
    return getSubOrder(a) - getSubOrder(b);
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
      elementSchemaVersion: 5,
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
    importReport,
  };
};

/**
 * The `linkcard` element type — an atomic single-object preview card for a URL
 * (title, hostname, description, favicon, optional preview image).
 */
import { allKnownFields, registerElementType } from "../registry.js";
import { facilitationFlags } from "../facilitation.js";
import { elementTags } from "../tags.js";
import {
  array,
  clamp,
  nullableString,
  number,
  oneOf,
  plainObject,
  preserveUnknownFields,
  string,
} from "../validate.js";

import type { ElementId, GroupId, LinkCardElement } from "../types.js";
import type { ElementSpec } from "../registry.js";
import type { RepairLog } from "../validate.js";

const FILL_STYLES = ["hachure", "cross-hatch", "solid", "zigzag"] as const;
const STROKE_STYLES = ["solid", "dashed", "dotted"] as const;
const STROKE_WIDTHS = [1, 2, 4] as const;
const ROUGHNESS_VALUES = [0, 1, 2] as const;

const KNOWN_FIELDS = [
  "url",
  "hostname",
  "title",
  "description",
  "faviconUrl",
  "previewImageUrl",
  "isDeleted",
] as const;

const validateLinkCard = (
  raw: Record<string, unknown>,
  log: RepairLog,
): LinkCardElement => {
  const base = preserveUnknownFields(raw, allKnownFields("linkcard"), log);
  const url = string(raw.url, "", log, "url");
  let defaultHost = "";
  try {
    if (url) {
      defaultHost = new URL(url).hostname.replace(/^www\./, "");
    }
  } catch {
    defaultHost = url;
  }

  return {
    ...base,
    id: (raw.id as ElementId) ?? "",
    type: "linkcard",

    x: number(raw.x, 0, log, "x"),
    y: number(raw.y, 0, log, "y"),
    width: Math.abs(number(raw.width, 320, log, "width")),
    height: Math.abs(number(raw.height, 180, log, "height")),
    angle: number(raw.angle, 0, log, "angle") as LinkCardElement["angle"],

    strokeColor: string(raw.strokeColor, "#d0d4dc", log, "strokeColor"),
    backgroundColor: string(
      raw.backgroundColor,
      "#ffffff",
      log,
      "backgroundColor",
    ),
    fillStyle: oneOf(raw.fillStyle, FILL_STYLES, "solid", log, "fillStyle"),
    strokeWidth: oneOf(raw.strokeWidth, STROKE_WIDTHS, 1, log, "strokeWidth"),
    strokeStyle: oneOf(
      raw.strokeStyle,
      STROKE_STYLES,
      "solid",
      log,
      "strokeStyle",
    ),
    roundness: null,
    roughness: oneOf(raw.roughness, ROUGHNESS_VALUES, 0, log, "roughness"),
    opacity: clamp(
      number(raw.opacity, 100, log, "opacity"),
      0,
      100,
      log,
      "opacity",
    ),

    version: number(raw.version, 1, log, "version"),
    versionNonce: number(raw.versionNonce, 0, log, "versionNonce"),
    index: (raw.index as LinkCardElement["index"]) ?? null,

    created:
      raw.created === null || raw.created === undefined
        ? null
        : number(raw.created, 0, log, "created"),
    updated: number(raw.updated, 0, log, "updated"),
    isDeleted: raw.isDeleted === true,
    deletedAt:
      raw.deletedAt === null || raw.deletedAt === undefined
        ? null
        : number(raw.deletedAt, 0, log, "deletedAt"),

    groupIds: array<GroupId>(
      raw.groupIds,
      (item) => (typeof item === "string" ? (item as GroupId) : null),
      log,
      "groupIds",
    ),
    frameId: nullableString(raw.frameId, log, "frameId") as ElementId | null,
    containerId: nullableString(
      raw.containerId,
      log,
      "containerId",
    ) as ElementId | null,
    bindings: [],
    ...(typeof raw.recordId === "string" ? { recordId: raw.recordId } : {}),
    ...facilitationFlags(raw, log),
    ...elementTags(raw, log),
    link: nullableString(raw.link, log, "link") ?? (url || null),
    locked: raw.locked === true,
    ...(plainObject(raw.customData) ? { customData: raw.customData } : {}),

    url,
    hostname: string(raw.hostname, defaultHost, log, "hostname"),
    title: string(raw.title, defaultHost || url, log, "title"),
    description: nullableString(raw.description, log, "description"),
    faviconUrl: nullableString(raw.faviconUrl, log, "faviconUrl"),
    previewImageUrl: nullableString(
      raw.previewImageUrl,
      log,
      "previewImageUrl",
    ),
  };
};

export const LINK_CARD_SPEC: ElementSpec<LinkCardElement> = {
  type: "linkcard",
  knownFields: KNOWN_FIELDS,
  introducedAt: 5,
  migrations: [],
  validate: validateLinkCard,
};

registerElementType(LINK_CARD_SPEC);

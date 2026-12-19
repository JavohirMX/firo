import {
  applyDarkModeFilter,
  COLOR_WHITE,
  FRAME_STYLE,
  THEME,
  throttleRAF,
} from "@firo/common";
import { isElementLink } from "@firo/element";
import { createPlaceholderEmbeddableLabel } from "@firo/element";
import { getBoundTextElement } from "@firo/element";
import {
  isEmbeddableElement,
  isIframeLikeElement,
  isTextElement,
} from "@firo/element";
import {
  elementOverlapsWithFrame,
  getTargetFrame,
  shouldApplyFrameClip,
} from "@firo/element";

import {
  getRenderElementWithPositionOverride,
  resolveElementRenderState,
  renderElement,
} from "@firo/element";

import { getElementAbsoluteCoords } from "@firo/element";

import type { ElementRenderState } from "@firo/element";

import type {
  ElementsMap,
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
} from "@firo/element/types";

import {
  EXTERNAL_LINK_IMG,
  ELEMENT_LINK_IMG,
  getLinkHandleFromCoords,
} from "../components/hyperlink/helpers";

import {
  bootstrapCanvas,
  getNormalizedCanvasDimensions,
  snapScrollToDevicePixels,
} from "./helpers";

import type {
  StaticCanvasRenderConfig,
  StaticSceneRenderConfig,
} from "../scene/types";
import type { StaticCanvasAppState, Zoom, GridType } from "../types";

const GridLineColor = {
  [THEME.LIGHT]: {
    bold: "#c4c9d1",
    regular: "#e0e4ea",
  },
  [THEME.DARK]: {
    bold: applyDarkModeFilter("#cccccc"),
    regular: applyDarkModeFilter("#e5e5e5"),
  },
} as const;

const GridDotColor = {
  [THEME.LIGHT]: "#b9bec7",
  [THEME.DARK]: applyDarkModeFilter("#505058"),
} as const;

const GridCrossColor = {
  [THEME.LIGHT]: "#b8b8b8",
  [THEME.DARK]: applyDarkModeFilter("#b8b8b8"),
} as const;

export interface AdaptiveGridParameters {
  majorGridSize: number;
  minorGridSize: number;
  ratio: number;
  minorAlpha: number;
  majorScreenSpacing: number;
  minorScreenSpacing: number;
}

export const getAdaptiveGridParameters = (
  gridSize: number,
  zoomValue: number,
): AdaptiveGridParameters => {
  if (!Number.isFinite(zoomValue) || zoomValue <= 0 || gridSize <= 0) {
    return {
      majorGridSize: gridSize,
      minorGridSize: gridSize,
      ratio: 1,
      minorAlpha: 0,
      majorScreenSpacing: gridSize,
      minorScreenSpacing: gridSize,
    };
  }

  // 3x3 grid tiering: each major cell divides into 3x3 sub-cells (ratio = 3)
  const ratio = 3;
  const k = Math.floor(Math.log(30 / (gridSize * zoomValue)) / Math.log(3));
  const minorGridSize = gridSize * Math.pow(3, k);
  const majorGridSize = minorGridSize * 3;

  const minorScreen = minorGridSize * zoomValue;
  const majorScreen = majorGridSize * zoomValue;

  const fadeStart = 6;
  const fadeEnd = 28;

  const t = Math.max(
    0,
    Math.min(1, (minorScreen - fadeStart) / (fadeEnd - fadeStart)),
  );
  // Cubic smoothstep: zero derivative at BOTH t = 0 and t = 1 so emerging
  // and fading sub-tiers transition seamlessly without popping.
  const minorAlpha = t * t * (3 - 2 * t);

  return {
    majorGridSize,
    minorGridSize,
    ratio,
    minorAlpha,
    majorScreenSpacing: majorScreen,
    minorScreenSpacing: minorScreen,
  };
};

export const calculateEffectiveGridSize = (
  gridSize: number,
  zoomValue: number,
): number => {
  const params = getAdaptiveGridParameters(gridSize, zoomValue);
  return params.minorAlpha > 0.45 ? params.minorGridSize : params.majorGridSize;
};

export const strokeGrid = (
  context: CanvasRenderingContext2D,
  /** grid cell pixel size */
  gridSize: number,
  /** setting to 1 will disble bold lines */
  gridStep: number,
  scrollX: number,
  scrollY: number,
  zoom: Zoom,
  theme: StaticCanvasRenderConfig["theme"],
  width: number,
  height: number,
  scale: number,
  gridType: GridType = "dots",
) => {
  const { majorGridSize, minorGridSize, ratio, minorAlpha } =
    getAdaptiveGridParameters(gridSize, zoom.value);

  const getOffset = (scroll: number, size: number) =>
    (((scroll % size) + size) % size) - size;

  const offsetMajorX = getOffset(scrollX, majorGridSize);
  const offsetMajorY = getOffset(scrollY, majorGridSize);
  const offsetMinorX = getOffset(scrollX, minorGridSize);
  const offsetMinorY = getOffset(scrollY, minorGridSize);

  context.save();

  if (gridType === "dots") {
    const majorDotRadius = 1.5 / zoom.value;
    const minorDotRadius = (0.5 + 0.7 * minorAlpha) / zoom.value;
    context.fillStyle = GridDotColor[theme];

    // 1. Major dots
    context.globalAlpha = 0.85;
    context.beginPath();
    for (
      let x = offsetMajorX;
      x < offsetMajorX + width + majorGridSize * 2;
      x += majorGridSize
    ) {
      for (
        let y = offsetMajorY;
        y < offsetMajorY + height + majorGridSize * 2;
        y += majorGridSize
      ) {
        context.moveTo(x + majorDotRadius, y);
        context.arc(x, y, majorDotRadius, 0, Math.PI * 2);
      }
    }
    context.fill();

    // 2. Minor dots with smooth alpha fade
    if (minorAlpha > 0.01) {
      context.globalAlpha = minorAlpha * 0.8;
      context.beginPath();
      for (
        let x = offsetMinorX;
        x < offsetMinorX + width + minorGridSize * 2;
        x += minorGridSize
      ) {
        const isMajorX =
          Math.abs(Math.round((x - scrollX) / minorGridSize)) % ratio === 0;
        for (
          let y = offsetMinorY;
          y < offsetMinorY + height + minorGridSize * 2;
          y += minorGridSize
        ) {
          const isMajorY =
            Math.abs(Math.round((y - scrollY) / minorGridSize)) % ratio === 0;
          if (isMajorX && isMajorY) {
            continue;
          }
          context.moveTo(x + minorDotRadius, y);
          context.arc(x, y, minorDotRadius, 0, Math.PI * 2);
        }
      }
      context.fill();
    }

    context.restore();
    return;
  }

  if (gridType === "crosses") {
    const majorArm = 4 / zoom.value;
    const minorArm = 3 / zoom.value;
    context.lineWidth = 1 / zoom.value;
    context.strokeStyle = GridCrossColor[theme];

    // Major crosses
    context.globalAlpha = 1;
    context.beginPath();
    for (
      let x = offsetMajorX;
      x < offsetMajorX + width + majorGridSize * 2;
      x += majorGridSize
    ) {
      for (
        let y = offsetMajorY;
        y < offsetMajorY + height + majorGridSize * 2;
        y += majorGridSize
      ) {
        context.moveTo(x - majorArm, y);
        context.lineTo(x + majorArm, y);
        context.moveTo(x, y - majorArm);
        context.lineTo(x, y + majorArm);
      }
    }
    context.stroke();

    // Minor crosses
    if (minorAlpha > 0.01) {
      context.globalAlpha = minorAlpha;
      context.beginPath();
      for (
        let x = offsetMinorX;
        x < offsetMinorX + width + minorGridSize * 2;
        x += minorGridSize
      ) {
        const isMajorX =
          Math.abs(Math.round((x - scrollX) / minorGridSize)) % ratio === 0;
        for (
          let y = offsetMinorY;
          y < offsetMinorY + height + minorGridSize * 2;
          y += minorGridSize
        ) {
          const isMajorY =
            Math.abs(Math.round((y - scrollY) / minorGridSize)) % ratio === 0;
          if (isMajorX && isMajorY) {
            continue;
          }
          context.moveTo(x - minorArm, y);
          context.lineTo(x + minorArm, y);
          context.moveTo(x, y - minorArm);
          context.lineTo(x, y + minorArm);
        }
      }
      context.stroke();
    }

    context.restore();
    return;
  }

  if (gridType === "isometric") {
    const s = 1 / Math.sqrt(3);
    context.lineWidth = 1 / zoom.value;
    context.strokeStyle = GridLineColor[theme].regular;

    const renderIsometricPass = (
      step: number,
      alpha: number,
      skipMultiplesOf?: number,
    ) => {
      if (alpha <= 0.01) {
        return;
      }
      context.globalAlpha = alpha;
      const stepY = (2 * step) / Math.sqrt(3);
      const minX = offsetMinorX - step;
      const maxX = offsetMinorX + width + step * 2;
      const minY = offsetMinorY - step;
      const maxY = offsetMinorY + height + step * 2;

      context.beginPath();

      // 1. Vertical lines
      const startX = getOffset(scrollX, step);
      for (let x = startX; x <= maxX; x += step) {
        if (
          skipMultiplesOf &&
          Math.abs(Math.round((x - scrollX) / step)) %
            (skipMultiplesOf / step) ===
            0
        ) {
          continue;
        }
        context.moveTo(x, minY);
        context.lineTo(x, maxY);
      }

      // 2. Diagonal lines at +30 degrees (slope s)
      const cMin1 = minY - scrollY - s * (maxX - scrollX);
      const cMax1 = maxY - scrollY - s * (minX - scrollX);
      const startC1 = Math.floor(cMin1 / stepY) * stepY;
      for (let c = startC1; c <= cMax1; c += stepY) {
        if (
          skipMultiplesOf &&
          Math.abs(Math.round(c / stepY)) % (skipMultiplesOf / step) === 0
        ) {
          continue;
        }
        const y1 = scrollY + s * (minX - scrollX) + c;
        const y2 = scrollY + s * (maxX - scrollX) + c;
        context.moveTo(minX, y1);
        context.lineTo(maxX, y2);
      }

      // 3. Diagonal lines at -30 degrees (slope -s)
      const cMin2 = minY - scrollY + s * (minX - scrollX);
      const cMax2 = maxY - scrollY + s * (maxX - scrollX);
      const startC2 = Math.floor(cMin2 / stepY) * stepY;
      for (let c = startC2; c <= cMax2; c += stepY) {
        if (
          skipMultiplesOf &&
          Math.abs(Math.round(c / stepY)) % (skipMultiplesOf / step) === 0
        ) {
          continue;
        }
        const y1 = scrollY - s * (minX - scrollX) + c;
        const y2 = scrollY - s * (maxX - scrollX) + c;
        context.moveTo(minX, y1);
        context.lineTo(maxX, y2);
      }

      context.stroke();
    };

    // Major isometric pass
    renderIsometricPass(majorGridSize, 1.0);
    // Minor isometric pass
    renderIsometricPass(minorGridSize, minorAlpha, majorGridSize);

    context.restore();
    return;
  }

  // gridType === "lines"
  const spaceWidth = 1 / zoom.value;
  const devicePixels = zoom.value * scale;

  const snap = (position: number, maxWidthInCssPixels: number) => {
    const widthInDevicePixels = Math.max(
      1,
      Math.min(scale, Math.round(maxWidthInCssPixels * devicePixels)),
    );
    const center = widthInDevicePixels % 2 ? 0.5 : 0;
    return {
      position:
        (Math.round(position * devicePixels - center) + center) / devicePixels,
      lineWidth: widthInDevicePixels / devicePixels,
    };
  };

  // 1. Major grid lines (solid)
  context.globalAlpha = 0.75;
  context.setLineDash([]);
  context.strokeStyle = GridLineColor[theme].bold;

  // Major vertical lines
  for (
    let x = offsetMajorX;
    x < offsetMajorX + width + majorGridSize * 2;
    x += majorGridSize
  ) {
    const { position, lineWidth } = snap(x, 1);
    context.lineWidth = lineWidth;
    context.beginPath();
    context.moveTo(position, offsetMajorY - majorGridSize);
    context.lineTo(
      position,
      Math.ceil(offsetMajorY + height + majorGridSize * 2),
    );
    context.stroke();
  }

  // Major horizontal lines
  for (
    let y = offsetMajorY;
    y < offsetMajorY + height + majorGridSize * 2;
    y += majorGridSize
  ) {
    const { position, lineWidth } = snap(y, 1);
    context.lineWidth = lineWidth;
    context.beginPath();
    context.moveTo(offsetMajorX - majorGridSize, position);
    context.lineTo(
      Math.ceil(offsetMajorX + width + majorGridSize * 2),
      position,
    );
    context.stroke();
  }

  // 2. Minor grid lines (dashed, with spacious cubic-smoothstep fade)
  // Keep line grid clean and breathable: hide sub-lines below 18px on screen
  // instead of turning into cramped graph paper at low zoom.
  const lineMinorT = Math.max(
    0,
    Math.min(1, (minorGridSize * zoom.value - 18) / (30 - 18)),
  );
  const lineMinorAlpha = lineMinorT * lineMinorT * (3 - 2 * lineMinorT);
  if (lineMinorAlpha > 0.01) {
    context.globalAlpha = lineMinorAlpha * 0.75;
    context.strokeStyle = GridLineColor[theme].regular;

    // Minor vertical lines
    for (
      let x = offsetMinorX;
      x < offsetMinorX + width + minorGridSize * 2;
      x += minorGridSize
    ) {
      const isMajor =
        Math.abs(Math.round((x - scrollX) / minorGridSize)) % ratio === 0;
      if (isMajor) {
        continue;
      }

      const { position, lineWidth } = snap(x, 1);
      context.lineWidth = lineWidth;
      const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];
      context.setLineDash(lineDash);
      context.beginPath();
      context.moveTo(position, offsetMinorY - minorGridSize);
      context.lineTo(
        position,
        Math.ceil(offsetMinorY + height + minorGridSize * 2),
      );
      context.stroke();
    }

    // Minor horizontal lines
    for (
      let y = offsetMinorY;
      y < offsetMinorY + height + minorGridSize * 2;
      y += minorGridSize
    ) {
      const isMajor =
        Math.abs(Math.round((y - scrollY) / minorGridSize)) % ratio === 0;
      if (isMajor) {
        continue;
      }

      const { position, lineWidth } = snap(y, 1);
      context.lineWidth = lineWidth;
      const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];
      context.setLineDash(lineDash);
      context.beginPath();
      context.moveTo(offsetMinorX - minorGridSize, position);
      context.lineTo(
        Math.ceil(offsetMinorX + width + minorGridSize * 2),
        position,
      );
      context.stroke();
    }
  }

  context.restore();
};

export const frameClip = (
  frame: ExcalidrawFrameLikeElement,
  context: CanvasRenderingContext2D,
  renderConfig: StaticCanvasRenderConfig,
  appState: StaticCanvasAppState,
) => {
  context.translate(frame.x + appState.scrollX, frame.y + appState.scrollY);
  context.beginPath();
  if (context.roundRect) {
    context.roundRect(
      0,
      0,
      frame.width,
      frame.height,
      FRAME_STYLE.radius / appState.zoom.value,
    );
  } else {
    context.rect(0, 0, frame.width, frame.height);
  }
  context.clip();
  context.translate(
    -(frame.x + appState.scrollX),
    -(frame.y + appState.scrollY),
  );
};

type LinkIconCanvas = HTMLCanvasElement & { zoom: number };

const linkIconCanvasCache: {
  regularLink: LinkIconCanvas | null;
  elementLink: LinkIconCanvas | null;
} = {
  regularLink: null,
  elementLink: null,
};

const renderLinkIcon = (
  element: NonDeletedExcalidrawElement,
  context: CanvasRenderingContext2D,
  appState: StaticCanvasAppState,
  elementsMap: ElementsMap,
  renderState: ElementRenderState,
) => {
  if (element.link && !appState.selectedElementIds[element.id]) {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, elementsMap);
    const [x, y, width, height] = getLinkHandleFromCoords(
      [
        x1 + renderState.offset.x,
        y1 + renderState.offset.y,
        x2 + renderState.offset.x,
        y2 + renderState.offset.y,
      ],
      element.angle,
      appState,
    );
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    context.save();
    context.translate(appState.scrollX + centerX, appState.scrollY + centerY);
    context.rotate(element.angle);

    const canvasKey = isElementLink(element.link)
      ? "elementLink"
      : "regularLink";

    let linkCanvas = linkIconCanvasCache[canvasKey];

    if (!linkCanvas || linkCanvas.zoom !== appState.zoom.value) {
      linkCanvas = Object.assign(document.createElement("canvas"), {
        zoom: appState.zoom.value,
      });
      // Canvas dimensions truncate to integers. At 4-5%, a link badge can
      // be smaller than one pixel; a zero-sized cache throws during blitting
      // and leaves the icon transform active for the following elements.
      linkCanvas.width = Math.max(
        1,
        Math.ceil(width * window.devicePixelRatio * appState.zoom.value),
      );
      linkCanvas.height = Math.max(
        1,
        Math.ceil(height * window.devicePixelRatio * appState.zoom.value),
      );
      linkIconCanvasCache[canvasKey] = linkCanvas;

      const linkCanvasCacheContext = linkCanvas.getContext("2d")!;
      linkCanvasCacheContext.scale(
        window.devicePixelRatio * appState.zoom.value,
        window.devicePixelRatio * appState.zoom.value,
      );

      // Seed a sane default so a corrupted color (silently rejected by the
      // canvas) falls back to white instead of a stale fillStyle.
      linkCanvasCacheContext.fillStyle = COLOR_WHITE;
      linkCanvasCacheContext.fillStyle =
        appState.viewBackgroundColor || COLOR_WHITE;

      linkCanvasCacheContext.fillRect(0, 0, width, height);

      if (canvasKey === "elementLink") {
        linkCanvasCacheContext.drawImage(ELEMENT_LINK_IMG, 0, 0, width, height);
      } else {
        linkCanvasCacheContext.drawImage(
          EXTERNAL_LINK_IMG,
          0,
          0,
          width,
          height,
        );
      }

      linkCanvasCacheContext.restore();
    }
    context.globalAlpha = renderState.opacity;
    context.drawImage(linkCanvas, x - centerX, y - centerY, width, height);
    context.restore();
  }
};
const _renderStaticScene = ({
  canvas,
  rc,
  elementsMap,
  allElementsMap,
  visibleElements,
  scale,
  appState: unsnappedAppState,
  renderConfig,
}: StaticSceneRenderConfig) => {
  if (canvas === null) {
    return;
  }

  const { renderGrid = true, isExporting } = renderConfig;
  // export draws vectors, not cached bitmaps — nothing to keep on the grid
  const appState = isExporting
    ? unsnappedAppState
    : snapScrollToDevicePixels(unsnappedAppState, scale);

  const [normalizedWidth, normalizedHeight] = getNormalizedCanvasDimensions(
    canvas,
    scale,
  );

  const context = bootstrapCanvas({
    canvas,
    scale,
    normalizedWidth,
    normalizedHeight,
    theme: appState.theme,
    isExporting,
    viewBackgroundColor: appState.viewBackgroundColor,
  });

  // Apply zoom
  context.scale(appState.zoom.value, appState.zoom.value);

  // Grid
  if (renderGrid) {
    strokeGrid(
      context,
      appState.gridSize,
      appState.gridStep,
      appState.scrollX,
      appState.scrollY,
      appState.zoom,
      renderConfig.theme,
      normalizedWidth / appState.zoom.value,
      normalizedHeight / appState.zoom.value,
      scale,
      appState.gridType,
    );
  }

  const groupsToBeAddedToFrame = new Set<string>();

  visibleElements.forEach((element) => {
    if (
      element.groupIds.length > 0 &&
      appState.frameToHighlight &&
      appState.selectedElementIds[element.id] &&
      (elementOverlapsWithFrame(
        element,
        appState.frameToHighlight,
        elementsMap,
      ) ||
        element.groupIds.find((groupId) => groupsToBeAddedToFrame.has(groupId)))
    ) {
      element.groupIds.forEach((groupId) =>
        groupsToBeAddedToFrame.add(groupId),
      );
    }
  });

  const inFrameGroupsMap = new Map<string, boolean>();

  const getRenderState = (element: ExcalidrawElement) =>
    resolveElementRenderState(
      element,
      elementsMap,
      renderConfig,
      allElementsMap,
    );

  const clipElementToFrame = (
    element: NonDeletedExcalidrawElement,
    renderState: ElementRenderState,
  ) => {
    if (
      !(element.frameId || appState.frameToHighlight?.id) ||
      !appState.frameRendering.enabled ||
      !appState.frameRendering.clip
    ) {
      return;
    }
    const targetFrame = getTargetFrame(element, elementsMap, appState);
    if (!targetFrame) {
      return;
    }
    const frameState = getRenderState(targetFrame);
    const frame = getRenderElementWithPositionOverride(
      targetFrame,
      frameState.offset,
    );
    const isTranslated = (state: ElementRenderState) =>
      state.offset.x !== 0 || state.offset.y !== 0;
    if (
      (element.frameId === frame.id &&
        (isTranslated(renderState) || isTranslated(frameState))) ||
      shouldApplyFrameClip(
        getRenderElementWithPositionOverride(element, renderState.offset),
        frame,
        appState,
        elementsMap,
        inFrameGroupsMap,
      )
    ) {
      frameClip(frame, context, renderConfig, appState);
    }
  };

  // Frames are artboards: paint their surface behind their children, which
  // precede the frame in document z-order. Never fill in the outline pass.
  if (appState.frameRendering.enabled && appState.frameRendering.outline) {
    visibleElements
      .filter((element) => element.type === "frame")
      .sort((a, b) => b.width * b.height - a.width * a.height)
      .forEach((element) => {
        const state = getRenderState(element);
        const frame = getRenderElementWithPositionOverride(
          element,
          state.offset,
        );
        context.save();
        context.globalAlpha = state.opacity;
        context.fillStyle = applyDarkModeFilter(
          element.backgroundColor === "transparent"
            ? "#ffffff"
            : element.backgroundColor,
          appState.theme === THEME.DARK,
        );
        context.translate(
          frame.x + appState.scrollX + frame.width / 2,
          frame.y + appState.scrollY + frame.height / 2,
        );
        context.rotate(frame.angle);
        context.fillRect(
          -frame.width / 2,
          -frame.height / 2,
          frame.width,
          frame.height,
        );
        context.restore();
      });
  }

  // Paint visible elements
  visibleElements
    .filter((el) => !isIframeLikeElement(el))
    .forEach((element) => {
      try {
        if (
          isTextElement(element) &&
          element.containerId &&
          elementsMap.has(element.containerId)
        ) {
          // will be rendered with the container
          return;
        }

        context.save();
        const boundTextElement = getBoundTextElement(element, elementsMap);

        const renderState = getRenderState(element);
        clipElementToFrame(element, renderState);
        renderElement(
          element,
          elementsMap,
          allElementsMap,
          rc,
          context,
          renderConfig,
          appState,
          renderState,
        );

        if (boundTextElement) {
          renderElement(
            boundTextElement,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
          );
        }

        context.restore();

        if (!isExporting && renderConfig.renderLinks !== false) {
          renderLinkIcon(element, context, appState, elementsMap, renderState);
        }
      } catch (error: any) {
        console.error(
          error,
          element.id,
          element.x,
          element.y,
          element.width,
          element.height,
        );
      }
    });

  // render embeddables on top
  visibleElements
    .filter((el) => isIframeLikeElement(el))
    .forEach((element) => {
      try {
        const renderState = getRenderState(element);
        context.save();
        clipElementToFrame(element, renderState);
        renderElement(
          element,
          elementsMap,
          allElementsMap,
          rc,
          context,
          renderConfig,
          appState,
          renderState,
        );

        if (
          isIframeLikeElement(element) &&
          (isExporting ||
            (isEmbeddableElement(element) &&
              renderConfig.embedsValidationStatus.get(element.id) !== true)) &&
          element.width &&
          element.height
        ) {
          const label = {
            ...createPlaceholderEmbeddableLabel(element),
            // Synthetic visual: resolve overrides and frame opacity through
            // its owner, without creating another animation target.
            id: element.id,
            frameId: element.frameId,
          };
          renderElement(
            label,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
          );
        }
        if (!isExporting && renderConfig.renderLinks !== false) {
          renderLinkIcon(element, context, appState, elementsMap, renderState);
        }
        context.restore();
      } catch (error: any) {
        console.error(error);
      }
    });

  // render pending nodes for flowcharts
  renderConfig.pendingFlowchartNodes?.forEach((element) => {
    try {
      renderElement(
        element,
        elementsMap,
        allElementsMap,
        rc,
        context,
        renderConfig,
        appState,
      );
    } catch (error) {
      console.error(error);
    }
  });
};

/** throttled to animation framerate */
export const renderStaticSceneThrottled = throttleRAF(
  (config: StaticSceneRenderConfig) => {
    _renderStaticScene(config);
  },
);

/**
 * Static scene is the non-ui canvas where we render elements.
 */
export const renderStaticScene = (
  renderConfig: StaticSceneRenderConfig,
  throttle?: boolean,
) => {
  if (throttle) {
    renderStaticSceneThrottled(renderConfig);
    return;
  }

  _renderStaticScene(renderConfig);
};

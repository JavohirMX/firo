/**
 * Atomic Miro-style canvas renderer for `linkcard` elements.
 *
 * Draws a single rounded card containing:
 * - Soft surface fill (#ffffff) + subtle border (#d8dce3) + light shadow
 * - Top header row with domain monogram badge, hostname, and external-link icon
 * - Bold wrapped title (up to 2 lines with ellipsis)
 * - Optional muted description preview (up to 3 lines with ellipsis)
 *
 * All typography and spacing scale smoothly with card width/height so both
 * compact cards (320×180) and large Miro embeds (1425×1146) remain crisp.
 */

export interface LinkCardRenderData {
  url: string;
  hostname: string;
  title: string;
  description?: string | null;
  faviconUrl?: string | null;
  previewImageUrl?: string | null;
}

const FONT_STACK = `"Open Sans", "Noto Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

export const getLinkCardData = (element: {
  customData?: Record<string, unknown>;
}): LinkCardRenderData | null => {
  const raw = element.customData?.firoLinkCard;
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.url !== "string" || !obj.url) {
    return null;
  }
  return {
    url: obj.url,
    hostname: typeof obj.hostname === "string" ? obj.hostname : obj.url,
    title:
      typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : typeof obj.hostname === "string"
        ? obj.hostname
        : obj.url,
    description: typeof obj.description === "string" ? obj.description : null,
    faviconUrl: typeof obj.faviconUrl === "string" ? obj.faviconUrl : null,
    previewImageUrl:
      typeof obj.previewImageUrl === "string" ? obj.previewImageUrl : null,
  };
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextClamped(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0 || maxLines <= 0) {
    return [];
  }
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      if (lines.length === maxLines) {
        let last = lines[maxLines - 1];
        while (
          last.length > 1 &&
          ctx.measureText(`${last}…`).width > maxWidth
        ) {
          last = last.slice(0, -1).trimEnd();
        }
        lines[maxLines - 1] = `${last}…`;
        return lines;
      }
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

export function renderLinkCard(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  data: LinkCardRenderData,
): void {
  if (width <= 0 || height <= 0) {
    return;
  }

  const radius = Math.max(
    8,
    Math.min(28, Math.round(Math.min(width, height) * 0.045)),
  );
  const padX = Math.max(16, Math.round(width * 0.055));
  const padY = Math.max(14, Math.round(height * 0.055));
  const innerW = Math.max(40, width - padX * 2);

  ctx.save();

  // 1. Card surface with subtle Miro-style elevation
  ctx.shadowColor = "rgba(15, 23, 42, 0.08)";
  ctx.shadowBlur = Math.max(4, Math.min(24, Math.round(width * 0.02)));
  ctx.shadowOffsetY = Math.max(1, Math.min(8, Math.round(height * 0.006)));
  drawRoundedRect(ctx, 0, 0, width, height, radius);
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  // Clear shadow before border & text
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = Math.max(1, Math.min(3, width * 0.002));
  ctx.strokeStyle = "#d8dce3";
  ctx.stroke();

  // 2. Top header row: domain monogram badge + hostname + external link button
  const headerH = Math.max(26, Math.min(110, Math.round(height * 0.14)));
  const badgeSize = Math.round(headerH * 0.85);
  const badgeY = padY;
  const hostFontSize = Math.max(11, Math.min(38, Math.round(width * 0.03)));

  // Monogram circle
  ctx.fillStyle = "#eef2ff";
  ctx.beginPath();
  ctx.arc(
    padX + badgeSize / 2,
    badgeY + headerH / 2,
    badgeSize / 2,
    0,
    Math.PI * 2,
  );
  ctx.fill();

  const initial = (data.hostname || "?").trim().charAt(0).toUpperCase() || "?";
  ctx.fillStyle = "#3b5bdb";
  ctx.font = `700 ${Math.max(
    10,
    Math.round(badgeSize * 0.48),
  )}px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initial, padX + badgeSize / 2, badgeY + headerH / 2 + 1);

  // External link button badge on top-right
  const btnSize = Math.round(headerH * 0.9);
  const btnX = width - padX - btnSize;
  const btnY = badgeY + (headerH - btnSize) / 2;
  drawRoundedRect(
    ctx,
    btnX,
    btnY,
    btnSize,
    btnSize,
    Math.round(btnSize * 0.22),
  );
  ctx.fillStyle = "#f1f3f5";
  ctx.fill();
  ctx.fillStyle = "#495057";
  ctx.font = `600 ${Math.max(12, Math.round(btnSize * 0.52))}px ${FONT_STACK}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("↗", btnX + btnSize / 2, btnY + btnSize / 2);

  // Hostname text
  const hostX = padX + badgeSize + Math.max(8, Math.round(width * 0.02));
  const maxHostW = Math.max(20, btnX - hostX - 12);
  ctx.fillStyle = "#5f6672";
  ctx.font = `500 ${hostFontSize}px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const hostLines = wrapTextClamped(ctx, data.hostname, maxHostW, 1);
  if (hostLines[0]) {
    ctx.fillText(hostLines[0], hostX, badgeY + headerH / 2);
  }

  // 3. Bold title
  const titleFontSize = Math.max(14, Math.min(72, Math.round(width * 0.056)));
  const titleLineHeight = titleFontSize * 1.25;
  let cursorY = badgeY + headerH + Math.max(12, Math.round(height * 0.05));

  ctx.fillStyle = "#1a1a1a";
  ctx.font = `700 ${titleFontSize}px ${FONT_STACK}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const titleLines = wrapTextClamped(ctx, data.title, innerW, 2);
  for (const line of titleLines) {
    if (cursorY + titleFontSize > height - padY) {
      break;
    }
    ctx.fillText(line, padX, cursorY);
    cursorY += titleLineHeight;
  }

  // 4. Optional description preview
  if (data.description && data.description.trim()) {
    cursorY += Math.max(6, Math.round(height * 0.025));
    const descFontSize = Math.max(12, Math.min(44, Math.round(width * 0.036)));
    const descLineHeight = descFontSize * 1.38;
    ctx.fillStyle = "#5f6672";
    ctx.font = `400 ${descFontSize}px ${FONT_STACK}`;
    const descLines = wrapTextClamped(ctx, data.description, innerW, 3);
    for (const line of descLines) {
      if (cursorY + descFontSize > height - padY) {
        break;
      }
      ctx.fillText(line, padX, cursorY);
      cursorY += descLineHeight;
    }
  }

  ctx.restore();
}

import { describe, expect, it } from "vitest";

import { hashBytes } from "@firo/doc";

import { DEFAULT_FONT_FAMILY, FONT_FAMILY } from "@firo/common";

import {
  convertFiroToMiroItems,
  convertMiroItemsToFiro,
  generateMiroCreationScript,
  mapMiroCapToArrowhead,
  miroHtmlToPlainText,
  miroHtmlToProseMirror,
  normalizeMiroColor,
  sniffImageDimensions,
} from "../miro";

import type { MiroItem } from "../miro";

describe("Miro conversion", () => {
  describe("htmlToText", () => {
    it("strips HTML tags and decodes entities", () => {
      const html =
        "<p>First line &amp; more</p><p>Second line &lt;test&gt;</p>";
      expect(miroHtmlToPlainText(html)).toBe(
        "First line & more\nSecond line <test>",
      );
    });

    it("handles line breaks <br>", () => {
      const html = "Hello<br/>World<br>Again";
      expect(miroHtmlToPlainText(html)).toBe("Hello\nWorld\nAgain");
    });
  });

  describe("mapMiroCapToArrowhead", () => {
    it("maps Miro line endings to Firo arrowheads", () => {
      expect(mapMiroCapToArrowhead("arrow")).toBe("arrow");
      expect(mapMiroCapToArrowhead("stealth")).toBe("arrow");
      expect(mapMiroCapToArrowhead("triangle")).toBe("triangle");
      expect(mapMiroCapToArrowhead("circle")).toBe("circle");
      expect(mapMiroCapToArrowhead("diamond")).toBe("diamond");
      expect(mapMiroCapToArrowhead("none")).toBeNull();
      expect(mapMiroCapToArrowhead(undefined)).toBeNull();
    });
  });

  describe("htmlToProseMirror rich text extraction", () => {
    it("extracts bold, italic, underline, strikethrough, code, and link marks", () => {
      const html =
        '<p><strong>Bold</strong> <em>Italic</em> <u>Underline</u> <s>Strike</s> <code>code</code> <a href="https://example.com">Link</a></p>';
      const doc = miroHtmlToProseMirror(html);

      expect(doc.type).toBe("doc");
      expect(doc.content).toHaveLength(1);

      const paragraph = doc.content![0];
      expect(paragraph.type).toBe("paragraph");
      expect(paragraph.content).toBeDefined();

      const textNodes = paragraph.content!;
      const boldNode = textNodes.find((n) => n.text === "Bold");
      expect(boldNode?.marks).toContainEqual({ type: "bold" });

      const italicNode = textNodes.find((n) => n.text === "Italic");
      expect(italicNode?.marks).toContainEqual({ type: "italic" });

      const underlineNode = textNodes.find((n) => n.text === "Underline");
      expect(underlineNode?.marks).toContainEqual({ type: "underline" });

      const strikeNode = textNodes.find((n) => n.text === "Strike");
      expect(strikeNode?.marks).toContainEqual({ type: "strike" });

      const codeNode = textNodes.find((n) => n.text === "code");
      expect(codeNode?.marks).toContainEqual({ type: "code" });

      const linkNode = textNodes.find((n) => n.text === "Link");
      expect(linkNode?.marks).toContainEqual({
        type: "link",
        attrs: { href: "https://example.com" },
      });
    });

    it("extracts text colors from span styles and font tags", () => {
      const html =
        '<p><span style="color: #ff0000">Red text</span> and <font color="#00ff00">Green text</font></p>';
      const doc = miroHtmlToProseMirror(html);
      const textNodes = doc.content![0].content!;

      const redNode = textNodes.find((n) => n.text === "Red text");
      expect(redNode?.marks).toContainEqual({
        type: "color",
        attrs: { color: "#ff0000" },
      });

      const greenNode = textNodes.find((n) => n.text === "Green text");
      expect(greenNode?.marks).toContainEqual({
        type: "color",
        attrs: { color: "#00ff00" },
      });
    });

    it("formats unordered lists with bullet prefixes and preserves inline marks", () => {
      const html =
        "<ul><li>First item</li><li>Second <strong>bold</strong> item</li></ul>";
      const doc = miroHtmlToProseMirror(html);

      expect(doc.content).toHaveLength(2);

      const p1 = doc.content![0];
      expect(p1.content![0].text).toBe("• First item");

      const p2 = doc.content![1];
      expect(p2.content![0].text).toBe("• Second ");
      expect(p2.content![1].text).toBe("bold");
      expect(p2.content![1].marks).toContainEqual({ type: "bold" });
      expect(p2.content![2].text).toBe(" item");
    });

    it("formats ordered lists with numbered prefixes", () => {
      const html = "<ol><li>Step one</li><li>Step two</li></ol>";
      const doc = miroHtmlToProseMirror(html);

      expect(doc.content).toHaveLength(2);
      expect(doc.content![0].content![0].text).toBe("1. Step one");
      expect(doc.content![1].content![0].text).toBe("2. Step two");
    });

    it("returns minimal valid document for empty or null HTML", () => {
      const docNull = miroHtmlToProseMirror(null);
      expect(docNull).toEqual({
        type: "doc",
        content: [{ type: "paragraph", content: [] }],
      });

      const docEmpty = miroHtmlToProseMirror("");
      expect(docEmpty).toEqual({
        type: "doc",
        content: [{ type: "paragraph", content: [] }],
      });
    });
  });

  describe("color mapping", () => {
    it("maps Miro color names to hex codes and supports opacity", () => {
      expect(normalizeMiroColor("yellow")).toBe("#ffdf5e");
      expect(normalizeMiroColor("cyan")).toBe("#9bf0e9");
      expect(normalizeMiroColor("blue")).toBe("#6cc4ff");
      expect(normalizeMiroColor("dark_blue")).toBe("#8bd3f7");
      expect(normalizeMiroColor("#123456")).toBe("#123456");
      expect(normalizeMiroColor(undefined, "transparent")).toBe("transparent");
      expect(normalizeMiroColor("#1a1a1a", "#1e1e1e", 0.1)).toBe(
        "rgba(26, 26, 26, 0.1)",
      );
    });
  });

  describe("convertMiroItemsToFiro", () => {
    it("converts sticky notes correctly with centered coordinates", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "sticky_1",
          type: "sticky_note",
          data: { content: "<p>Architecture Idea</p>" },
          position: { x: 200, y: 200, origin: "center" },
          geometry: { width: 100, height: 100 },
          style: { fillColor: "yellow", textAlign: "center" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems, {
        boardMeta: { name: "Test Board" },
      });

      expect(board.meta.name).toBe("Test Board");
      expect(board.elements.length).toBe(1);

      const note = board.elements[0];
      expect(note.type).toBe("stickynote");
      expect(note.text).toBe("Architecture Idea");
      // Top-left: x = 200 - 100/2 = 150, y = 200 - 100/2 = 150
      expect(note.x).toBe(150);
      expect(note.y).toBe(150);
      expect(note.backgroundColor).toBe("#ffdf5e");
      expect(note.textAlign).toBe("center");
      expect((note.customData as any)?.autoFontSize).toBe(true);
    });

    it("preserves Miro group membership, including nested groups", async () => {
      const miroItems: MiroItem[] = [
        { id: "g_outer", type: "group", itemsIds: ["g_inner", "shape_a"] },
        { id: "g_inner", type: "group", itemsIds: ["sticky_a"] },
        {
          id: "sticky_a",
          type: "sticky_note",
          groupId: "g_inner",
          data: { content: "<p>grouped note</p>" },
          position: { x: 100, y: 100, origin: "center" },
          geometry: { width: 100, height: 100 },
        },
        {
          id: "shape_a",
          type: "shape",
          groupId: "g_outer",
          data: { shape: "rectangle" },
          position: { x: 400, y: 100, origin: "center" },
          geometry: { width: 80, height: 80 },
        },
        {
          id: "shape_b",
          type: "shape",
          data: { shape: "rectangle" },
          position: { x: 700, y: 100, origin: "center" },
          geometry: { width: 80, height: 80 },
        },
      ];

      const { board, warnings } = await convertMiroItemsToFiro(miroItems);

      // Groups themselves produce no elements and no warnings.
      expect(board.elements.length).toBe(3);
      expect(warnings).toEqual([]);

      const note = board.elements.find((el) => el.type === "stickynote");
      expect(note?.groupIds).toEqual([
        "miro_group_g_inner",
        "miro_group_g_outer",
      ]);

      const groupedShape = board.elements.find((el) => el.id === "shape_a");
      expect(groupedShape?.groupIds).toEqual(["miro_group_g_outer"]);

      const ungrouped = board.elements.find((el) => el.id === "shape_b");
      expect(ungrouped?.groupIds).toEqual([]);
    });

    it("survives cyclic group data without hanging", async () => {
      const miroItems: MiroItem[] = [
        { id: "g1", type: "group", itemsIds: ["g2"] },
        { id: "g2", type: "group", itemsIds: ["g1"] },
        {
          id: "sticky_c",
          type: "sticky_note",
          groupId: "g1",
          data: { content: "<p>cyclic</p>" },
          position: { x: 100, y: 100, origin: "center" },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const note = board.elements.find((el) => el.type === "stickynote");
      expect(note?.groupIds).toEqual(["miro_group_g1", "miro_group_g2"]);
    });

    it("converts embeds to linked placeholder rectangles with a host label", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "embed_1",
          type: "embed",
          url: "https://example.com/article/123",
          mode: "inline",
          position: { x: 400, y: 300, origin: "center" },
          geometry: { width: 320, height: 180 },
        },
      ];

      const { board, warnings } = await convertMiroItemsToFiro(miroItems);

      expect(board.elements.length).toBe(1);
      const card = board.elements[0];
      expect(card.type).toBe("linkcard");
      expect(card.url).toBe("https://example.com/article/123");
      expect(card.hostname).toBe("example.com");
      expect(card.title).toBe("example.com");
      expect(card.link).toBe("https://example.com/article/123");
      expect(card.x).toBe(400 - 160);
      expect(card.y).toBe(300 - 90);
      expect(warnings.some((w) => w.includes("native linkcard"))).toBe(true);
    });

    it("drops unsupported item types with a warning naming the type", async () => {
      // Grounded 2026-11-01 against a real export: its 250 unsupported items
      // (curve, stencil, Miro's own "unsupported" tombstones, table_text,
      // code, stamp, emoji, table) arrive content-stripped - position and
      // size only - so no faithful conversion is possible from that export.
      // Pin the current contract: drop with a type-naming warning, never
      // silently. (Whether these should become visible placeholders instead
      // is an open product decision.)
      const miroItems: MiroItem[] = [
        {
          id: "curve_1",
          type: "curve",
          position: { x: 100, y: 100, origin: "center" },
          geometry: { width: 200, height: 50 },
        },
      ];

      const { board, warnings } = await convertMiroItemsToFiro(miroItems);

      expect(board.elements).toHaveLength(0);
      expect(
        warnings.some((w) => w.includes('Unsupported Miro item type "curve"')),
      ).toBe(true);
    });

    it("converts shapes (circle to ellipse, round rectangle)", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "circle_1",
          type: "shape",
          data: { shape: "circle" },
          position: { x: 100, y: 100, origin: "center" },
          geometry: { width: 80, height: 80 },
          style: { fillColor: "cyan", borderColor: "#000000" },
        },
        {
          id: "rect_1",
          type: "shape",
          data: { shape: "round_rectangle" },
          position: { x: 300, y: 300, origin: "center" },
          geometry: { width: 120, height: 60 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);

      const circle = board.elements.find((e) => e.id === "circle_1");
      const rect = board.elements.find((e) => e.id === "rect_1");
      expect(board.elements.length).toBe(2);
      expect(circle?.type).toBe("ellipse");
      expect(circle?.backgroundColor).toBe("#9bf0e9");

      expect(rect?.type).toBe("rectangle");
      expect(rect?.roundness).toEqual({ type: 3 });
    });

    it("positions shape labels from exported vertical alignment and color", async () => {
      const base = {
        type: "shape" as const,
        data: { shape: "rectangle", content: "Hi" },
        geometry: { width: 200, height: 200 },
      };
      const miroItems: MiroItem[] = [
        {
          ...base,
          id: "mid",
          position: { x: 0, y: 0, origin: "center" },
          style: { textAlignVertical: "middle", color: "#123456" },
        },
        {
          ...base,
          id: "top",
          position: { x: 0, y: 1000, origin: "center" },
          style: { textAlignVertical: "top" },
        },
        {
          ...base,
          id: "unspecified",
          position: { x: 0, y: 2000, origin: "center" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const labelOf = (id: string) =>
        board.elements.find((el) => el.id === `${id}_text`) as any;
      const shapeOf = (id: string) =>
        board.elements.find((el) => el.id === id) as any;

      // Explicit middle: the estimated one-line block (20 * 1.25 = 25) is
      // centered in the 200-tall shape: y = shape.y + (200 - 25) / 2.
      const midShape = shapeOf("mid");
      const midLabel = labelOf("mid");
      expect(midLabel.y).toBeCloseTo(midShape.y + (200 - 25) / 2, 5);
      expect(midLabel.height).toBeCloseTo(25, 5);
      // Explicit exported text color wins over the contrast heuristic.
      expect(midLabel.strokeColor).toBe("#123456");

      // Explicit top and absent alignment both keep the shape's top edge.
      expect(labelOf("top").y).toBe(shapeOf("top").y);
      expect(labelOf("unspecified").y).toBe(shapeOf("unspecified").y);
    });

    it("wraps long shape labels at the shape width and disables autoResize", async () => {
      const longText = `${"word "
        .repeat(60)
        .trim()}\nsecond paragraph stays a paragraph`;
      const miroItems: MiroItem[] = [
        {
          id: "wrap",
          type: "shape",
          data: { shape: "rectangle", content: longText },
          position: { x: 0, y: 0, origin: "center" },
          geometry: { width: 220, height: 2000 },
          style: { textAlignVertical: "middle" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const label = board.elements.find((el) => el.id === "wrap_text") as any;
      const shape = board.elements.find((el) => el.id === "wrap") as any;

      // Wrapped: more lines than the two hard paragraphs, and the box stays
      // at the shape width instead of re-fitting to one long line.
      expect(label.text).toContain("\n");
      const renderedLines = label.text.split("\n").length;
      expect(renderedLines).toBeGreaterThan(2);
      expect(label.width).toBe(shape.width);
      expect(label.autoResize).toBe(false);
      expect(label.height).toBeCloseTo(
        renderedLines * label.fontSize * 1.25,
        5,
      );
      // Middle alignment centers the whole wrapped block in the tall shape.
      expect(label.y).toBeCloseTo(shape.y + (2000 - label.height) / 2, 5);
    });

    it("unbinds connector endpoints whose target was dropped, with a warning", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "shape_ok",
          type: "shape",
          data: { shape: "rectangle" },
          position: { x: 0, y: 0, origin: "center" },
          geometry: { width: 100, height: 100 },
        },
        {
          id: "gone_1",
          type: "curve",
          position: { x: 300, y: 0, origin: "center" },
          geometry: { width: 100, height: 100 },
        } as any,
        {
          id: "conn_1",
          type: "connector",
          position: { x: 50, y: 50, origin: "center" },
          geometry: { width: 200, height: 0 },
          start: {
            item: "shape_ok",
            position: { x: 1, y: 0.5 },
            snapTo: "right",
          },
          end: { item: "gone_1", position: { x: 0, y: 0.5 }, snapTo: "left" },
        } as any,
      ];

      const { board, warnings } = await convertMiroItemsToFiro(miroItems);
      const arrow = board.elements.find((el) => el.id === "conn_1") as any;
      expect(arrow).toBeTruthy();
      // Surviving endpoint stays bound; dropped endpoint is unbound.
      expect(arrow.startBinding?.elementId).toBe("shape_ok");
      expect(arrow.endBinding).toBeNull();
      expect(arrow.bindings).toHaveLength(1);
      // Geometry still resolved against the dropped item's own bounds:
      // bounds left edge = 300 - 100/2 = 250; end = 250 + 0*100.
      expect(arrow.x + arrow.points[1][0]).toBeCloseTo(250, 5);
      expect(
        warnings.some((w: string) => w.includes("connector endpoint(s)")),
      ).toBe(true);
    });

    it("decodes HTML entities in frame titles", async () => {
      const { board } = await convertMiroItemsToFiro([
        {
          id: "frame_ent",
          type: "frame",
          title: "Q&amp;A &#39;Notes&#39;",
          position: { x: 0, y: 0, origin: "center" },
          geometry: { width: 400, height: 300 },
        } as any,
      ]);
      const frame = board.elements.find((el) => el.id === "frame_ent") as any;
      expect(frame).toBeTruthy();
      expect(frame.name).toBe("Q&A 'Notes'");
    });

    it("converts frames and preserves containment", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "frame_1",
          type: "frame",
          data: { title: "Sprint 1" },
          position: { x: 500, y: 500, origin: "center" },
          geometry: { width: 400, height: 300 },
        },
        {
          id: "item_in_frame",
          type: "sticky_note",
          parentId: "frame_1",
          data: { content: "Inside Frame" },
          position: { x: 450, y: 450, origin: "center" },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);

      const frame = board.elements.find((e) => e.type === "frame");
      const note = board.elements.find((e) => e.type === "stickynote");

      expect(frame).toBeDefined();
      expect(frame?.name).toBe("Sprint 1");

      expect(note).toBeDefined();
      expect(note?.containerId).toBe("frame_1");
      expect(note?.frameId).toBe("frame_1");
    });

    it("converts connectors and binds endpoints", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "n1",
          type: "sticky_note",
          data: { content: "Node 1" },
        },
        {
          id: "n2",
          type: "sticky_note",
          data: { content: "Node 2" },
        },
        {
          id: "c1",
          type: "connector",
          start: { item: "n1" },
          end: { item: "n2" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const arrow = board.elements.find((e) => e.type === "arrow");

      expect(arrow).toBeDefined();
      const bindings = arrow?.bindings as { elementId: string }[];
      expect(bindings.length).toBe(2);
      expect(bindings[0].elementId).toBe("n1");
      expect(bindings[1].elementId).toBe("n2");
    });

    it("translates frame-relative coordinates to absolute canvas positions", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "frame_parent",
          type: "frame",
          data: { title: "Section" },
          position: { x: 1000, y: 1000, origin: "center" }, // top-left is 600, 700
          geometry: { width: 800, height: 600 },
        },
        {
          id: "child_note",
          type: "sticky_note",
          parentId: "frame_parent",
          data: { content: "Child Note" },
          position: { x: 100, y: 150, origin: "top-left" },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const child = board.elements.find((e) => e.id === "child_note");

      expect(child).toBeDefined();
      // Frame top-left is 1000 - 400 = 600, 1000 - 300 = 700.
      // Relative child top-left 100, 150 -> absolute canvas 700, 850.
      expect(child?.x).toBe(700);
      expect(child?.y).toBe(850);
      expect(child?.frameId).toBe("frame_parent");
    });

    it("resolves images using URL resource ID and maps to assets", async () => {
      const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const mediaFiles = new Map<string, Uint8Array>([["88888", fakePng]]);

      const miroItems: MiroItem[] = [
        {
          id: "img_1",
          type: "image",
          data: {
            url: "https://miro.com/api/v1/boards/uXjVO123/resources/88888/download",
          },
          position: { x: 200, y: 200 },
          geometry: { width: 400, height: 300 },
        },
      ];

      const { board, assetsToPut } = await convertMiroItemsToFiro(miroItems, {
        mediaFiles,
      });

      expect(board.elements.length).toBe(1);
      const img = board.elements[0];
      expect(img.type).toBe("image");
      expect(img.fileId).toBeTruthy();
      expect(assetsToPut.size).toBe(1);
      const firstAsset = Array.from(assetsToPut.values())[0];
      expect(firstAsset.mimeType).toBe("image/png");
    });

    it("leaves unresolved images pending instead of guessing from archive order", async () => {
      const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const mediaFiles = new Map<string, Uint8Array>([["photo.png", fakePng]]);

      const miroItems: MiroItem[] = [
        {
          id: "img_guess",
          type: "image",
          position: { x: 0, y: 0 },
          geometry: { width: 100, height: 80 },
        },
      ];

      const { board, warnings, assetsToPut } = await convertMiroItemsToFiro(
        miroItems,
        {
          mediaFiles,
        },
      );

      expect(board.elements.length).toBe(1);
      expect(board.elements[0].fileId).toBeNull();
      expect(board.elements[0].status).toBe("pending");
      expect(assetsToPut.size).toBe(0);
      expect(
        warnings.some(
          (w) => w.includes("not matched") && w.includes("img_guess"),
        ),
      ).toBe(true);
    });

    it("does not warn when an image resolves through a resource reference", async () => {
      const fakePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const mediaFiles = new Map<string, Uint8Array>([["88888", fakePng]]);

      const miroItems: MiroItem[] = [
        {
          id: "img_exact",
          type: "image",
          data: {
            url: "https://miro.com/api/v1/boards/uXjVO123/resources/88888/download",
          },
          position: { x: 0, y: 0 },
          geometry: { width: 100, height: 80 },
        },
      ];

      const { warnings } = await convertMiroItemsToFiro(miroItems, {
        mediaFiles,
      });

      expect(warnings.some((w) => w.includes("archive order"))).toBe(false);
    });

    it("picks high-contrast white text for dark sticky note backgrounds", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "dark_note",
          type: "sticky_note",
          data: { content: "Dark Note" },
          style: { fillColor: "black" },
          position: { x: 0, y: 0 },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const note = board.elements[0];
      expect(note.strokeColor).toBe("#ffffff");
    });

    it("calculates relative position cascades accurately for arbitrarily nested elements (sticky in card in frame in section)", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "sec_1",
          type: "section",
          data: { title: "Architecture Section" },
          position: { x: 1000, y: 1000, origin: "top-left" },
          geometry: { width: 2000, height: 1600 },
        },
        {
          id: "frame_1",
          type: "frame",
          parentId: "sec_1",
          data: { title: "Inner Frame" },
          position: { x: 200, y: 150, origin: "top-left" },
          geometry: { width: 1000, height: 800 },
        },
        {
          id: "card_1",
          type: "card",
          parentId: "frame_1",
          data: {
            title: "API Gateway Card",
            description: "Handles incoming routing",
          },
          position: { x: 100, y: 120, origin: "top-left" },
          geometry: { width: 300, height: 180 },
        },
        {
          id: "sticky_1",
          type: "sticky_note",
          parentId: "card_1",
          data: { content: "<p><strong>Auth</strong> token check</p>" },
          position: { x: 30, y: 40, origin: "top-left" },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);

      const sectionEl = board.elements.find((e) => e.id === "sec_1");
      const frameEl = board.elements.find((e) => e.id === "frame_1");
      const cardEl = board.elements.find((e) => e.id === "card_1");
      const stickyEl = board.elements.find((e) => e.id === "sticky_1");

      expect(sectionEl).toBeDefined();
      expect(frameEl).toBeDefined();
      expect(cardEl).toBeDefined();
      expect(stickyEl).toBeDefined();

      // Section is at top-level canvas coords
      expect(sectionEl?.x).toBe(1000);
      expect(sectionEl?.y).toBe(1000);
      expect(sectionEl?.width).toBe(2000);
      expect(sectionEl?.height).toBe(1600);

      // Frame top-left = section.x + 200, section.y + 150 = 1200, 1150
      expect(frameEl?.x).toBe(1200);
      expect(frameEl?.y).toBe(1150);
      expect(frameEl?.containerId).toBe("sec_1");
      expect(frameEl?.frameId).toBe("sec_1");

      // Card top-left = frame.x + 100, frame.y + 120 = 1300, 1270
      expect(cardEl?.x).toBe(1300);
      expect(cardEl?.y).toBe(1270);
      expect(cardEl?.containerId).toBe("frame_1");
      expect(cardEl?.frameId).toBe("frame_1");

      // Sticky top-left = card.x + 30, card.y + 40 = 1330, 1310
      expect(stickyEl?.x).toBe(1330);
      expect(stickyEl?.y).toBe(1310);
      expect(stickyEl?.containerId).toBe("card_1");
      expect(stickyEl?.frameId).toBe("frame_1");

      // Verify Z-Index order: outer section (depth 0) before frame (depth 1) before card before sticky
      const secIdx = board.elements.findIndex((e) => e.id === "sec_1");
      const frameIdx = board.elements.findIndex((e) => e.id === "frame_1");
      const cardIdx = board.elements.findIndex((e) => e.id === "card_1");
      const stickyIdx = board.elements.findIndex((e) => e.id === "sticky_1");

      expect(secIdx).toBeLessThan(frameIdx);
      expect(frameIdx).toBeLessThan(cardIdx);
      expect(cardIdx).toBeLessThan(stickyIdx);
    });

    it("converts orthogonal elbow connectors with labels and line endings", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "step_a",
          type: "shape",
          data: { shape: "rectangle", content: "Step A" },
          position: { x: 100, y: 100, origin: "top-left" },
          geometry: { width: 100, height: 60 },
        },
        {
          id: "step_b",
          type: "shape",
          data: { shape: "rectangle", content: "Step B" },
          position: { x: 400, y: 300, origin: "top-left" },
          geometry: { width: 100, height: 60 },
        },
        {
          id: "conn_1",
          type: "connector",
          shape: "elbowed",
          start: { item: "step_a" },
          end: { item: "step_b" },
          style: {
            startStrokeCap: "circle",
            endStrokeCap: "triangle",
            strokeColor: "#ff5500",
            strokeWidth: 3,
            strokeStyle: "dashed",
          },
          captions: [
            {
              content: "Data Pipeline",
              position: 0.5,
            },
          ],
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);

      const arrow = board.elements.find((e) => e.id === "conn_1");
      expect(arrow).toBeDefined();
      expect(arrow?.type).toBe("arrow");
      expect(arrow?.elbowed).toBe(true);
      expect(arrow?.roundness).toBeNull();
      expect(arrow?.startArrowhead).toBe("circle");
      expect(arrow?.endArrowhead).toBe("triangle");
      expect(arrow?.strokeColor).toBe("#ff5500");
      expect(arrow?.strokeWidth).toBe(3);
      expect(arrow?.strokeStyle).toBe("dashed");

      // Start: Step A center = (150, 130)
      // End: Step B center = (450, 330)
      // dx = 300, dy = 200
      expect(arrow?.points).toEqual([
        [0, 0],
        [150, 0],
        [150, 200],
        [300, 200],
      ]);

      // Check bound label text element
      const boundElements = arrow?.boundElements as {
        id: string;
        type: string;
      }[];
      expect(boundElements).toHaveLength(1);
      expect(boundElements[0].type).toBe("text");

      const labelEl = board.elements.find((e) => e.id === boundElements[0].id);
      expect(labelEl).toBeDefined();
      expect(labelEl?.type).toBe("text");
      expect(labelEl?.text).toBe("Data Pipeline");
      expect(labelEl?.containerId).toBe("conn_1");
      expect(labelEl?.textAlign).toBe("center");
      expect(labelEl?.verticalAlign).toBe("middle");
      expect(labelEl?.richText).toBeDefined();
    });

    it("converts curved connectors with proportional roundness", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "c_curve",
          type: "connector",
          shape: "curved",
          position: { x: 50, y: 50, origin: "top-left" },
          geometry: { width: 200, height: 100 },
          style: {
            endStrokeCap: "diamond",
          },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const arrow = board.elements.find((e) => e.id === "c_curve");

      expect(arrow).toBeDefined();
      expect(arrow?.elbowed).toBe(false);
      expect(arrow?.roundness).toEqual({ type: 2 });
      expect(arrow?.endArrowhead).toBe("diamond");
      expect(arrow?.points).toEqual([
        [0, 0],
        [200 * 0.45, 0],
        [200 * 0.55, 100],
        [200, 100],
      ]);
    });

    it("preserves ProseMirror richText formatting on converted elements", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "rich_sticky",
          type: "sticky_note",
          data: {
            content:
              "<p><strong>High priority:</strong> <em>Refactor</em> sync logic</p><ul><li>Write tests</li><li>Check perf</li></ul>",
          },
          position: { x: 100, y: 100 },
          geometry: { width: 200, height: 200 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const note = board.elements[0];

      // Plain text for canvas renderer compatibility
      expect(typeof note.text).toBe("string");
      expect(note.text).toContain("High priority: Refactor sync logic");
      expect(note.text).toContain("Write tests");

      // ProseMirror document for rich-text fidelity
      const richText = note.richText as { type: string; content?: unknown[] };
      expect(richText).toBeDefined();
      expect(richText.type).toBe("doc");
      expect(Array.isArray(richText.content)).toBe(true);
      expect(richText.content?.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe("real .rtb backup serialization (grounded 2026-10-30)", () => {
    it("maps light_pink fillColor instead of dropping it to transparent", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "lp1",
          type: "sticky_note",
          shape: "square",
          content: "note",
          style: { fillColor: "light_pink" },
          origin: "center",
          relativeTo: "canvas_center",
          x: 0,
          y: 0,
          width: 200,
          height: 200,
        },
      ];
      const { board } = await convertMiroItemsToFiro(miroItems);
      const el = board.elements.find((e) => e.id === "lp1");
      expect(el?.backgroundColor).toBe("#f8b3e0");
    });

    it("honors top-level origin field from backup items", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "o1",
          type: "sticky_note",
          shape: "square",
          content: "note",
          origin: "top-left",
          relativeTo: "canvas_center",
          x: 100,
          y: 50,
          width: 200,
          height: 100,
        },
      ];
      const { board } = await convertMiroItemsToFiro(miroItems);
      const el = board.elements.find((e) => e.id === "o1");
      expect(el?.x).toBe(100);
      expect(el?.y).toBe(50);
    });

    it("resolves fractional bound connector endpoints against item bounds", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "a",
          type: "sticky_note",
          shape: "square",
          content: "A",
          origin: "center",
          x: 0,
          y: 0,
          width: 200,
          height: 200,
        },
        {
          id: "b",
          type: "sticky_note",
          shape: "square",
          content: "B",
          origin: "center",
          x: 1000,
          y: 0,
          width: 200,
          height: 200,
        },
        {
          id: "c1",
          type: "connector",
          shape: "straight",
          start: { item: "a", position: { x: 1, y: 0.75 }, snapTo: "right" },
          end: { item: "b", position: { x: 0, y: 0.25 }, snapTo: "left" },
          width: 800,
          height: 0,
        },
      ];
      const { board } = await convertMiroItemsToFiro(miroItems);
      const arrow = board.elements.find((e) => e.type === "arrow");
      expect(arrow).toBeDefined();
      // A box is x:-100..100; right edge at x=100, y at (0.75-0.5)*200=50.
      expect(arrow?.x).toBeCloseTo(100, 5);
      expect(arrow?.y).toBeCloseTo(50, 5);
      // B box is x:900..1100; left edge x=900 -> dx=800.
      expect(arrow?.width).toBeCloseTo(800, 5);
      const startBinding = arrow?.startBinding as { focus: number };
      const endBinding = arrow?.endBinding as { focus: number };
      expect(startBinding.focus).toBeCloseTo(0.5, 5);
      expect(endBinding.focus).toBeCloseTo(-0.5, 5);
    });
  });

  describe("Firo to Miro export", () => {
    it("converts Firo elements back to Miro items", () => {
      const firoElements = [
        {
          id: "firo_note",
          type: "stickynote",
          text: "Back to Miro",
          x: 100,
          y: 100,
          width: 150,
          height: 150,
          backgroundColor: "#fbf34c",
          textAlign: "center",
        },
      ];

      const miroItems = convertFiroToMiroItems(firoElements);
      expect(miroItems.length).toBe(1);
      expect(miroItems[0].type).toBe("sticky_note");
      expect(miroItems[0].data?.content).toBe("Back to Miro");
      expect(miroItems[0].position?.x).toBe(175); // 100 + 150/2
      expect(miroItems[0].position?.y).toBe(175);
      expect(miroItems[0].style?.fillColor).toBe("yellow");
    });

    it("generates an executable Miro Web SDK script", () => {
      const firoElements = [
        {
          id: "el1",
          type: "stickynote",
          text: "Hello",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        },
      ];

      const script = generateMiroCreationScript(firoElements);
      expect(script).toContain("miro.board.createStickyNote");
      expect(script).toContain("Hello");
    });
  });

  describe("Miro import enhancements", () => {
    it("scales font size according to Miro item.scale", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "text-scale-1",
          type: "text",
          data: { content: "Scaled Title" },
          position: { x: 0, y: 0 },
          geometry: { width: 200, height: 50 },
          style: { fontSize: 14 },
          scale: 2.5,
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      expect(board.elements.length).toBe(1);
      const textEl = board.elements[0];
      expect(textEl.type).toBe("text");
      // 14 * 2.5 = 35
      expect(textEl.fontSize).toBe(35);
      expect(textEl.fontFamily).toBe(FONT_FAMILY["Open Sans"]);
    });

    it("maps exported Miro font families to the bundled fonts", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "text-noto",
          type: "text",
          data: { content: "Noto text" },
          position: { x: 0, y: 0 },
          geometry: { width: 200, height: 50 },
          style: { fontFamily: "noto_sans" },
        },
        {
          id: "text-noto-enum",
          type: "text",
          data: { content: "Noto enum text" },
          position: { x: 0, y: 100 },
          geometry: { width: 200, height: 50 },
          style: { fontFamily: "NotoSans" },
        },
        {
          id: "text-open",
          type: "text",
          data: { content: "Open Sans text" },
          position: { x: 0, y: 200 },
          geometry: { width: 200, height: 50 },
          style: { fontFamily: "open_sans" },
        },
        {
          id: "text-fredoka",
          type: "text",
          data: { content: "Fredoka text" },
          position: { x: 0, y: 300 },
          geometry: { width: 200, height: 50 },
          style: { fontFamily: "fredoka_one" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const byId = (id: string) => board.elements.find((e) => e.id === id);
      expect(byId("text-noto")?.fontFamily).toBe(FONT_FAMILY["Noto Sans"]);
      expect(byId("text-noto-enum")?.fontFamily).toBe(FONT_FAMILY["Noto Sans"]);
      expect(byId("text-open")?.fontFamily).toBe(FONT_FAMILY["Open Sans"]);
      expect(byId("text-fredoka")?.fontFamily).toBe(FONT_FAMILY["Fredoka One"]);
    });

    it("falls back to the default font for families Firo does not ship", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "text-unknown",
          type: "text",
          data: { content: "Unshipped font text" },
          position: { x: 0, y: 0 },
          geometry: { width: 200, height: 50 },
          style: { fontFamily: "permanent_marker" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      expect(board.elements[0].fontFamily).toBe(DEFAULT_FONT_FAMILY);
    });

    it("applies the exported font to sticky notes and shape labels", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "sticky-font",
          type: "sticky_note",
          data: { content: "Noto sticky" },
          position: { x: 0, y: 0 },
          geometry: { width: 200, height: 200 },
          style: { fontFamily: "noto_sans" },
        },
        {
          id: "shape-font",
          type: "shape",
          data: { shape: "rectangle", content: "Open Sans label" },
          position: { x: 300, y: 0 },
          geometry: { width: 200, height: 100 },
          style: { fontFamily: "open_sans" },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const sticky = board.elements.find((e) => e.type === "stickynote");
      const label = board.elements.find(
        (e) => e.type === "text" && e.containerId,
      );
      expect(sticky?.fontFamily).toBe(FONT_FAMILY["Noto Sans"]);
      expect(label?.fontFamily).toBe(FONT_FAMILY["Open Sans"]);
    });

    it("preserves explicit sticky note font sizes without preset quantization", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "sticky-1",
          type: "sticky_note",
          data: { content: "Small sticky" },
          position: { x: 0, y: 0 },
          geometry: { width: 100, height: 100 },
          style: { fontSize: 13 },
        },
        {
          id: "sticky-2",
          type: "sticky_note",
          data: { content: "Medium sticky" },
          position: { x: 200, y: 0 },
          geometry: { width: 100, height: 100 },
          style: { fontSize: 22 },
        },
        {
          id: "sticky-3",
          type: "sticky_note",
          data: { content: "Large sticky" },
          position: { x: 400, y: 0 },
          geometry: { width: 100, height: 100 },
          style: { fontSize: 34 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      expect(board.elements.length).toBe(3);

      expect(board.elements[0].fontSize).toBe(13);
      expect(board.elements[0].textAlign).toBe("center");
      expect(board.elements[0].verticalAlign).toBe("middle");

      expect(board.elements[1].fontSize).toBe(22);
      expect(board.elements[2].fontSize).toBe(34);
    });

    it("does not choose between duplicate archive resource titles", async () => {
      const { board, assetsToPut } = await convertMiroItemsToFiro(
        [{ id: "unidentified", type: "image", title: "image.png" }],
        {
          resources: [
            { id: "111111", name: "image.png", extension: "png" },
            { id: "222222", name: "image.png", extension: "png" },
          ],
          mediaFiles: new Map([
            ["111111.png", new Uint8Array([137, 80, 78, 71, 1])],
            ["222222.png", new Uint8Array([137, 80, 78, 71, 2])],
          ]),
        },
      );
      expect(board.elements[0]).toMatchObject({
        fileId: null,
        status: "pending",
      });
      expect(assetsToPut.size).toBe(0);
    });

    it("matches remapped media by byte identity instead of archive order or title", async () => {
      const right = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
      const wrong = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);
      const mediaSha256 = await hashBytes(right.buffer);
      const { board, assetsToPut } = await convertMiroItemsToFiro(
        [
          {
            id: "copied-id",
            type: "image",
            title: "wrong.png",
            mediaSha256,
            x: 120,
            y: 300,
            width: 400,
            height: 200,
          },
        ],
        {
          mediaFiles: new Map([
            ["wrong.png", wrong],
            ["original-resource.png", right],
          ]),
        },
      );
      expect(board.elements[0]).toMatchObject({
        fileId: mediaSha256,
        x: -80,
        y: 200,
        width: 400,
        height: 200,
      });
      expect(assetsToPut.get(mediaSha256)?.bytes).toEqual(right);
      const unresolved = await convertMiroItemsToFiro(
        [
          {
            id: "copied-id",
            type: "image",
            title: "wrong.png",
            mediaSha256: "0".repeat(64),
          },
        ],
        { mediaFiles: new Map([["wrong.png", wrong]]) },
      );
      expect(unresolved.board.elements[0]).toMatchObject({
        fileId: null,
        status: "pending",
      });
      expect(unresolved.assetsToPut.size).toBe(0);
    });

    it("extracts and indexes media files into assetsToPut", async () => {
      const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const mediaFiles = new Map<string, Uint8Array>([
        ["resources/12345.png", pngBytes],
      ]);

      const miroItems: MiroItem[] = [
        {
          id: "img-1",
          type: "image",
          data: {},
          position: { x: 100, y: 100 },
          geometry: { width: 200, height: 150 },
          resourceId: "12345",
        },
      ];

      const { board, assetsToPut } = await convertMiroItemsToFiro(miroItems, {
        mediaFiles,
      });

      expect(board.elements.length).toBe(1);
      const imgEl = board.elements[0];
      expect(imgEl.type).toBe("image");
      expect(imgEl.fileId).toBeDefined();

      expect(assetsToPut.size).toBe(1);
      const asset = Array.from(assetsToPut.values())[0];
      expect(asset.hash).toBe(imgEl.fileId);
      expect(asset.mimeType).toBe("image/png");
      expect(asset.bytes).toEqual(pngBytes);
    });
  });

  describe("Miro 1:1 Parity Enhancements", () => {
    it("converts extended polygon shapes into closed loop lines with bound text and containers", async () => {
      const items: MiroItem[] = [
        {
          id: "poly-tri",
          type: "shape",
          data: { shape: "triangle", content: "Triangle Label" },
          position: { x: 100, y: 100 },
          geometry: { width: 120, height: 100 },
          style: { fillColor: "#ff5722", borderColor: "#bf360c" },
        },
        {
          id: "poly-star",
          type: "shape",
          data: { shape: "star", content: "Star Note" },
          position: { x: 300, y: 100 },
          geometry: { width: 150, height: 150 },
          style: { fillColor: "#ffd600" },
        },
        {
          id: "poly-hex",
          type: "shape",
          data: { shape: "hexagon" },
          position: { x: 500, y: 100 },
          geometry: { width: 100, height: 100 },
        },
      ];

      const { board, itemCounts } = await convertMiroItemsToFiro(items);
      expect(itemCounts?.shapes).toBe(3);

      // Triangle emits: transparent bounding rectangle (for connector binding), polygon closed line, and text label
      const triContainer = board.elements.find((el) => el.id === "poly-tri");
      expect(triContainer).toMatchObject({
        type: "rectangle",
        backgroundColor: "transparent",
        strokeColor: "transparent",
      });

      const triLine = board.elements.find((el) => el.id === "poly-tri_polygon");
      expect(triLine).toMatchObject({
        type: "line",
        isPathALoop: true,
        backgroundColor: "#ff5722",
        strokeColor: "#bf360c",
      });
      expect(Array.isArray((triLine as any).points)).toBe(true);
      expect((triLine as any).points.length).toBe(4); // 3 vertices + closing point

      const triText = board.elements.find((el) => el.id === "poly-tri_text");
      expect(triText).toMatchObject({
        type: "text",
        containerId: "poly-tri",
      });
      expect(String(triText?.text)).toContain("Triangle");
      expect(String(triText?.text)).toContain("Label");

      // Star shape has 10 vertices + closing point
      const starLine = board.elements.find(
        (el) => el.id === "poly-star_polygon",
      );
      expect(starLine).toBeDefined();
      expect((starLine as any).isPathALoop).toBe(true);
      expect((starLine as any).points.length).toBe(11);

      // Hexagon has 6 vertices + closing point
      const hexLine = board.elements.find((el) => el.id === "poly-hex_polygon");
      expect(hexLine).toBeDefined();
      expect((hexLine as any).points.length).toBe(7);
    });

    it("converts Miro tables into structured visual cell grids with header formatting", async () => {
      const tableItem: MiroItem = {
        id: "miro-table-1",
        type: "table",
        position: { x: 200, y: 300 },
        geometry: { width: 300, height: 120 },
        data: {
          columns: [{ width: 100 }, { width: 200 }],
          rows: [{ height: 40 }, { height: 80 }],
          cells: [
            { row: 0, column: 0, content: "Header 1" },
            { row: 0, column: 1, content: "Header 2" },
            { row: 1, column: 0, content: "Cell A" },
            { row: 1, column: 1, content: "Cell B" },
          ],
        },
      };

      const { board, itemCounts } = await convertMiroItemsToFiro([tableItem]);
      expect(itemCounts?.tables).toBe(1);

      // Expect 4 cell rectangles + 4 text labels
      const cells = board.elements.filter(
        (el) =>
          el.type === "rectangle" &&
          String(el.id).startsWith("miro-table-1_cell_"),
      );
      expect(cells.length).toBe(4);

      // Header cell has default subtle gray header background
      const headerCell = board.elements.find(
        (el) => el.id === "miro-table-1_cell_0_0",
      );
      expect(headerCell).toMatchObject({
        x: 50, // 200 - 300/2
        y: 240, // 300 - 120/2
        width: 100,
        height: 40,
        backgroundColor: "#f5f6f8",
      });

      const headerText = board.elements.find(
        (el) => el.id === "miro-table-1_cell_0_0_text",
      );
      expect(headerText).toMatchObject({
        type: "text",
        text: "Header 1",
        containerId: "miro-table-1_cell_0_0",
      });

      // Data cell
      const dataCell = board.elements.find(
        (el) => el.id === "miro-table-1_cell_1_1",
      );
      expect(dataCell).toMatchObject({
        x: 150, // 50 + 100
        y: 280, // 240 + 40
        width: 200,
        height: 80,
        backgroundColor: "#ffffff",
      });

      // All elements share the table group
      expect(headerCell?.groupIds).toContain("miro_table_miro-table-1");
      expect(dataCell?.groupIds).toContain("miro_table_miro-table-1");
    });

    it("converts Miro code blocks into dark syntax containers with Cascadia monospace font and language badges", async () => {
      const codeItem: MiroItem = {
        id: "code-block-1",
        type: "code_block",
        position: { x: 400, y: 400 },
        geometry: { width: 320, height: 180 },
        data: {
          code: "const greeting = 'Hello Miro parity!';\nconsole.log(greeting);",
          language: "typescript",
        },
      };

      const { board, itemCounts } = await convertMiroItemsToFiro([codeItem]);
      expect(itemCounts?.codeBlocks).toBe(1);

      const container = board.elements.find((el) => el.id === "code-block-1");
      expect(container).toMatchObject({
        type: "rectangle",
        backgroundColor: "#1e1e1e",
        strokeColor: "#333333",
      });

      const badge = board.elements.find((el) => el.id === "code-block-1_badge");
      expect(badge).toMatchObject({
        type: "text",
        text: "TYPESCRIPT",
        fontFamily: FONT_FAMILY.Cascadia,
      });

      const codeText = board.elements.find(
        (el) => el.id === "code-block-1_text",
      );
      expect(codeText).toMatchObject({
        type: "text",
        fontFamily: FONT_FAMILY.Cascadia,
        strokeColor: "#d4d4d4",
      });
      expect(String(codeText?.text)).toContain(
        "const greeting = 'Hello Miro parity!';",
      );
    });

    it("converts Miro cards with top accent bar, rich content, and status pills", async () => {
      const cardItem: MiroItem = {
        id: "card-1",
        type: "card",
        position: { x: 600, y: 200 },
        geometry: { width: 260, height: 140 },
        data: {
          title: "Implement Miro Parity",
          description: "High fidelity import for all elements",
          status: "in_progress",
        },
        style: {
          cardTheme: "#27ae60",
        },
      };

      const { board, itemCounts } = await convertMiroItemsToFiro([cardItem]);
      expect(itemCounts?.cards).toBe(1);

      const container = board.elements.find((el) => el.id === "card-1");
      expect(container).toMatchObject({
        type: "rectangle",
        backgroundColor: "#ffffff",
        strokeColor: "#e0e0e0",
      });

      const accentBar = board.elements.find((el) => el.id === "card-1_accent");
      expect(accentBar).toMatchObject({
        type: "rectangle",
        backgroundColor: "#27ae60",
        height: 4,
      });

      const textEl = board.elements.find((el) => el.id === "card-1_text");
      expect(textEl).toBeDefined();
      expect(String(textEl?.text)).toContain("Implement Miro Parity");
      expect(String(textEl?.text)).toContain(
        "High fidelity import for all elements",
      );

      const statusBg = board.elements.find(
        (el) => el.id === "card-1_status_bg",
      );
      expect(statusBg).toBeDefined();
      const statusText = board.elements.find(
        (el) => el.id === "card-1_status_text",
      );
      expect(statusText).toMatchObject({
        type: "text",
        text: "IN_PROGRESS",
      });

      // Elements share card group
      expect(container?.groupIds).toContain("miro_card_card-1");
      expect(accentBar?.groupIds).toContain("miro_card_card-1");
      expect(textEl?.groupIds).toContain("miro_card_card-1");
    });

    it("converts freehand drawings and pen curves into native freedraw elements", async () => {
      const drawingItem: MiroItem = {
        id: "draw-1",
        type: "drawing",
        position: { x: 100, y: 100 },
        geometry: { width: 100, height: 80 },
        points: [
          [100, 100],
          [120, 130],
          [150, 140],
          [200, 180],
        ],
        style: {
          strokeColor: "#9c27b0",
          strokeWidth: 4,
        },
      };

      const { board, itemCounts } = await convertMiroItemsToFiro([drawingItem]);
      expect(itemCounts?.drawings).toBe(1);

      const freedraw = board.elements.find((el) => el.id === "draw-1");
      expect(freedraw).toMatchObject({
        type: "freedraw",
        strokeColor: "#9c27b0",
        strokeWidth: 4,
        simulatePressure: true,
      });
      // Normalized local points starting from [0, 0]
      expect((freedraw as any).points[0]).toEqual([0, 0]);
      expect(
        (freedraw as any).points[(freedraw as any).points.length - 1],
      ).toEqual([100, 80]);
    });

    it("routes orthogonal elbow connectors directionally according to attachment snap points", async () => {
      // Case 1: startSnap is "bottom" -> vertical exit first
      const vConnector: MiroItem = {
        id: "conn-v",
        type: "connector",
        shape: "elbowed",
        position: { x: 0, y: 0 },
        geometry: { width: 100, height: 100 },
        start: { position: { x: 0, y: 0 }, snapTo: "bottom" },
        end: { position: { x: 100, y: 100 }, snapTo: "top" },
      };

      // Case 2: startSnap is "right" -> horizontal exit first
      const hConnector: MiroItem = {
        id: "conn-h",
        type: "connector",
        shape: "elbowed",
        position: { x: 0, y: 0 },
        geometry: { width: 100, height: 100 },
        start: { position: { x: 0, y: 0 }, snapTo: "right" },
        end: { position: { x: 100, y: 100 }, snapTo: "left" },
      };

      const { board } = await convertMiroItemsToFiro([vConnector, hConnector]);

      const vArrow = board.elements.find((el) => el.id === "conn-v");
      expect(vArrow).toBeDefined();
      expect((vArrow as any).elbowed).toBe(true);
      // Vertical exit first: [0, 0] -> [0, 50] -> [100, 50] -> [100, 100]
      expect((vArrow as any).points).toEqual([
        [0, 0],
        [0, 50],
        [100, 50],
        [100, 100],
      ]);

      const hArrow = board.elements.find((el) => el.id === "conn-h");
      expect(hArrow).toBeDefined();
      expect((hArrow as any).elbowed).toBe(true);
      // Horizontal exit first: [0, 0] -> [50, 0] -> [50, 100] -> [100, 100]
      expect((hArrow as any).points).toEqual([
        [0, 0],
        [50, 0],
        [50, 100],
        [100, 100],
      ]);
    });

    it("formats HTML ordered lists with correct numbering prefixes in plain and rich text", () => {
      const html =
        "<ol><li>First step</li><li>Second step</li><li>Third step</li></ol>";
      const plain = miroHtmlToPlainText(html);
      expect(plain).toBe("1. First step\n2. Second step\n3. Third step");

      const proseMirror = miroHtmlToProseMirror(html);
      expect(proseMirror).toBeDefined();
      expect((proseMirror as any).content[0].content[0].text).toContain(
        "1. First step",
      );
    });

    it("converts stencils into diagram nodes and keeps connectors bound", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "stencil-decision",
          type: "stencil",
          x: 100,
          y: 100,
          width: 168,
          height: 168,
          shape: "decision",
          content: "<p>Is valid?</p>",
        },
        {
          id: "stencil-process",
          type: "stencil",
          x: 400,
          y: 100,
          width: 180,
          height: 120,
          content: "<p>Process payment</p>",
        },
        {
          id: "conn-stencil",
          type: "connector",
          start: { item: "stencil-decision" },
          end: { item: "stencil-process" },
          captions: [{ content: "Yes" }],
        },
      ];

      const { board, warnings } = await convertMiroItemsToFiro(miroItems);
      expect(warnings).toEqual([]);

      const decisionEl = board.elements.find(
        (e) => e.id === "stencil-decision",
      );
      expect(decisionEl).toBeDefined();
      expect(decisionEl?.type).toBe("diamond");

      const processEl = board.elements.find((e) => e.id === "stencil-process");
      expect(processEl).toBeDefined();
      expect(processEl?.type).toBe("rectangle");

      const arrow = board.elements.find((e) => e.id === "conn-stencil");
      expect(arrow).toBeDefined();
      expect((arrow as any).bindings).toHaveLength(2);
      expect((arrow as any).bindings[0].elementId).toBe("stencil-decision");
      expect((arrow as any).bindings[1].elementId).toBe("stencil-process");
    });

    it("maps flowchart shapes to correct geometries without mixing them up", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "fc-decision",
          type: "shape",
          shape: "flow_chart_decision",
          geometry: { width: 150, height: 150 },
        },
        {
          id: "fc-io",
          type: "shape",
          shape: "flow_chart_input_output",
          geometry: { width: 160, height: 100 },
        },
        {
          id: "fc-terminator",
          type: "shape",
          shape: "flow_chart_terminator",
          geometry: { width: 140, height: 70 },
        },
        {
          id: "fc-prep",
          type: "shape",
          shape: "flow_chart_preparation",
          geometry: { width: 160, height: 90 },
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);

      const decision = board.elements.find((e) => e.id === "fc-decision");
      expect(decision?.type).toBe("diamond");

      const terminator = board.elements.find((e) => e.id === "fc-terminator");
      expect(terminator?.type).toBe("rectangle");
      expect(terminator?.roundness).toEqual({ type: 3 });

      const ioPolygon = board.elements.find((e) => e.id === "fc-io_polygon");
      expect(ioPolygon).toBeDefined();
      expect(ioPolygon?.type).toBe("line");

      const prepPolygon = board.elements.find(
        (e) => e.id === "fc-prep_polygon",
      );
      expect(prepPolygon).toBeDefined();
      expect(prepPolygon?.type).toBe("line");
    });

    it("converts unsupported layout columns and table text without dropping them", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "col-1",
          type: "unsupported",
          x: 500,
          y: 200,
          width: 790,
          height: 16000,
        },
        {
          id: "tt-1",
          type: "table_text",
          parentId: "tbl-1",
          x: 100,
          y: 100,
          width: 200,
          height: 50,
          content: "<p>Column Header</p>",
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const col = board.elements.find((e) => e.id === "col-1");
      expect(col).toBeDefined();
      expect(col?.type).toBe("rectangle");
      expect(col?.backgroundColor).toBe("#ffffff");
      expect(col?.strokeStyle).toBe("solid");

      const text = board.elements.find((e) => e.id === "tt-1");
      expect(text).toBeDefined();
      expect(text?.type).toBe("text");
      expect(text?.text).toBe("Column Header");
    });

    it("sniffs dimensions from PNG, GIF, JPEG, and HEIC headers", () => {
      // PNG 800x600: bytes 16-23 are big-endian width and height
      const fakePng = new Uint8Array(32);
      fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      fakePng[18] = 0x03;
      fakePng[19] = 0x20; // 800
      fakePng[22] = 0x02;
      fakePng[23] = 0x58; // 600
      const pngDims = sniffImageDimensions(fakePng);
      expect(pngDims).toEqual({
        width: 800,
        height: 600,
        aspectRatio: 800 / 600,
      });

      // GIF 320x240: bytes 6-9 are little-endian width and height
      const fakeGif = new Uint8Array(16);
      fakeGif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
      fakeGif[6] = 0x40;
      fakeGif[7] = 0x01; // 320
      fakeGif[8] = 0xf0;
      fakeGif[9] = 0x00; // 240
      const gifDims = sniffImageDimensions(fakeGif);
      expect(gifDims).toEqual({
        width: 320,
        height: 240,
        aspectRatio: 320 / 240,
      });

      // JPEG 1920x1080 SOF0
      const fakeJpg = new Uint8Array([
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0x03,
        0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
      ]);
      const jpgDims = sniffImageDimensions(fakeJpg);
      expect(jpgDims).toEqual({
        width: 1920,
        height: 1080,
        aspectRatio: 1920 / 1080,
      });

      // HEIC with ispe box: 640x896
      const fakeHeic = new Uint8Array(48);
      fakeHeic.set([0x66, 0x74, 0x79, 0x70], 4); // ftyp
      const ispeOffset = 16;
      fakeHeic.set([0x69, 0x73, 0x70, 0x65], ispeOffset); // ispe
      fakeHeic[ispeOffset + 10] = 0x02;
      fakeHeic[ispeOffset + 11] = 0x80; // width 640
      fakeHeic[ispeOffset + 14] = 0x03;
      fakeHeic[ispeOffset + 15] = 0x80; // height 896
      const heicDims = sniffImageDimensions(fakeHeic);
      expect(heicDims).toEqual({
        width: 640,
        height: 896,
        aspectRatio: 640 / 896,
      });
    });

    it("matches media from RTB archives by aspect ratio and sequence when item IDs are widget IDs", async () => {
      // Create 2 fake PNG images with different aspect ratios
      const landscapePng = new Uint8Array(32);
      landscapePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      landscapePng[18] = 0x04;
      landscapePng[19] = 0x00; // 1024
      landscapePng[22] = 0x02;
      landscapePng[23] = 0x00; // 512 -> AR 2.0

      const portraitPng = new Uint8Array(32);
      portraitPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      portraitPng[18] = 0x02;
      portraitPng[19] = 0x00; // 512
      portraitPng[22] = 0x04;
      portraitPng[23] = 0x00; // 1024 -> AR 0.5

      const mediaFiles = new Map<string, Uint8Array>([
        ["3458764510000000001.png", landscapePng],
        ["3458764510000000002.png", portraitPng],
      ]);

      // Miro items exported from miro.board.get() have widget IDs and empty url
      const miroItems: MiroItem[] = [
        {
          id: "3458764690000000001",
          type: "image",
          x: 100,
          y: 100,
          width: 400,
          height: 200, // AR 2.0
          url: "",
        },
        {
          id: "3458764690000000002",
          type: "image",
          x: 600,
          y: 100,
          width: 200,
          height: 400, // AR 0.5
          url: "",
        },
      ];

      const { board, assetsToPut } = await convertMiroItemsToFiro(miroItems, {
        mediaFiles,
        allowHeuristicMediaMatch: true,
      });

      expect(board.elements.length).toBe(2);
      const img1 = board.elements.find((e) => e.id === "3458764690000000001");
      const img2 = board.elements.find((e) => e.id === "3458764690000000002");

      expect(img1?.status).toBe("saved");
      expect(img1?.fileId).toBeDefined();

      expect(img2?.status).toBe("saved");
      expect(img2?.fileId).toBeDefined();

      expect(assetsToPut.size).toBe(2);
      expect(assetsToPut.has(img1!.fileId as string)).toBe(true);
      expect(assetsToPut.has(img2!.fileId as string)).toBe(true);
    });

    it("converts embed cards with title from URL fragment and white card styling", async () => {
      const miroItems: MiroItem[] = [
        {
          id: "embed-1",
          type: "embed",
          x: 200,
          y: 300,
          width: 300,
          height: 200,
          url: "https://www.icloud.com/pages/0123abc#C26-Final_Challenge-Health-Pediatric_ECG-1",
        },
      ];

      const { board } = await convertMiroItemsToFiro(miroItems);
      const card = board.elements.find((e) => e.id === "embed-1");
      expect(card?.type).toBe("linkcard");
      expect(card?.hostname).toBe("icloud.com");
      expect(card?.title).toBe("C26 Final Challenge Health Pediatric ECG 1");
    });

    it("keeps unmatched images as pending placeholders by default without aspect-ratio guessing", async () => {
      const landscapePng = new Uint8Array(24);
      landscapePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      landscapePng[18] = 0x04;
      landscapePng[22] = 0x02;
      const mediaFiles = new Map<string, Uint8Array>([
        ["3458764510000000001.png", landscapePng],
      ]);
      const { board, importReport } = await convertMiroItemsToFiro(
        [
          {
            id: "3458764690000000099",
            type: "image",
            x: 0,
            y: 0,
            width: 400,
            height: 200,
            url: "",
          },
        ],
        { mediaFiles },
      );
      const img = board.elements.find((e) => e.id === "3458764690000000099");
      expect(img?.status).toBe("pending");
      expect(img?.fileId).toBeNull();
      expect(importReport?.mediaUnmatched).toBe(1);
    });

    it("applies fillOpacity and borderOpacity to colors while keeping element opacity at 100 and borderWidth 0 intact", async () => {
      const { board } = await convertMiroItemsToFiro([
        {
          id: "shape-opacity",
          type: "shape",
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 200,
          height: 100,
          style: {
            fillColor: "#ff0000",
            fillOpacity: 0.2,
            borderColor: "#1a1a1a",
            borderOpacity: 0.1,
            borderWidth: 0,
          },
        },
      ]);
      const shape = board.elements.find((e) => e.id === "shape-opacity");
      expect(shape?.opacity).toBe(100);
      expect(shape?.strokeWidth).toBe(0);
      expect(String(shape?.backgroundColor)).toContain("rgba(");
      expect(String(shape?.backgroundColor)).toContain("0.2");
      expect(String(shape?.strokeColor)).toContain("rgba(");
      expect(String(shape?.strokeColor)).toContain("0.1");
    });

    it("layers shapes largest-area-first below stickies and text", async () => {
      const { board } = await convertMiroItemsToFiro([
        {
          id: "sticky-1",
          type: "sticky_note",
          content: "<p>Sticky</p>",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          exportIndex: 1,
        },
        {
          id: "shape-small",
          type: "shape",
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          exportIndex: 2,
        },
        {
          id: "shape-bg",
          type: "shape",
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 1000,
          height: 1000,
          exportIndex: 3,
        },
        {
          id: "text-top",
          type: "text",
          content: "<p>Top</p>",
          x: 0,
          y: 0,
          width: 100,
          height: 40,
          exportIndex: 4,
        },
      ]);
      const order = board.elementOrder;
      expect(order.indexOf("shape-bg")).toBeLessThan(
        order.indexOf("shape-small"),
      );
      expect(order.indexOf("shape-small")).toBeLessThan(
        order.indexOf("sticky-1"),
      );
      expect(order.indexOf("sticky-1")).toBeLessThan(order.indexOf("text-top"));
    });

    it("renders PDF document items as labelled placeholder cards instead of broken images", async () => {
      const { board, importReport } = await convertMiroItemsToFiro([
        {
          id: "doc-1",
          type: "document",
          title: "Specs.pdf",
          x: 100,
          y: 100,
          width: 300,
          height: 400,
        },
      ]);
      const card = board.elements.find((e) => e.id === "doc-1");
      const label = board.elements.find((e) => e.id === "doc-1_text");
      expect(card?.type).toBe("rectangle");
      expect(label?.type).toBe("text");
      expect(String(label?.text)).toContain("Specs.pdf");
      expect(importReport?.documentPlaceholders).toBe(1);
    });

    it("converts REST API doc_format Markdown items into rich-text document cards", async () => {
      const { board, importReport } = await convertMiroItemsToFiro([
        {
          id: "doc-format-1",
          type: "doc_format",
          x: 1000,
          y: 2000,
          width: 1200,
          height: 1600,
          data: {
            contentType: "markdown",
            content: "# About Home ECG Devices\n\n- **Key point** one",
          },
        },
      ]);
      const card = board.elements.find((e) => e.id === "doc-format-1");
      const body = board.elements.find((e) => e.id === "doc-format-1_text");
      expect(card?.type).toBe("rectangle");
      expect(card?.backgroundColor).toBe("#ffffff");
      expect(body?.type).toBe("text");
      expect(String(body?.text)).toContain("About Home ECG Devices");
      expect(String(body?.text)).toContain("Key point");
      expect(importReport?.docsImported).toBe(1);
    });

    it("keeps single-ended connectors anchored along snapTo instead of shooting to (0, 0)", async () => {
      const { board } = await convertMiroItemsToFiro([
        {
          id: "tbl-1",
          type: "table",
          x: 2000,
          y: 3000,
          width: 1000,
          height: 800,
        },
        {
          id: "conn-dangling",
          type: "connector",
          start: {
            item: "tbl-1",
            position: { x: 0.5, y: 1 },
            snapTo: "bottom",
          },
          end: undefined,
          x: undefined,
          y: undefined,
          width: 40,
          height: 120,
          style: { strokeColor: "#333333", strokeWidth: 16 },
        },
      ]);
      const arrow = board.elements.find((e) => e.id === "conn-dangling") as
        | { x: number; y: number; points: [number, number][] }
        | undefined;
      expect(arrow).toBeDefined();
      expect(arrow!.y).toBe(3400);
      expect(arrow!.points[arrow!.points.length - 1]).toEqual([0, 120]);
    });

    it("emits a single atomic linkcard for large Miro embeds", async () => {
      const { board } = await convertMiroItemsToFiro([
        {
          id: "embed-large",
          type: "embed",
          x: 0,
          y: 0,
          width: 1425,
          height: 1146,
          url: "https://scholar.google.com/citations?hl=en&user=-kt8T0QAAAAJ",
        },
      ]);
      expect(board.elements.length).toBe(1);
      const card = board.elements[0];
      expect(card.type).toBe("linkcard");
      expect(card.hostname).toBe("scholar.google.com");
      expect(card.width).toBe(1425);
      expect(card.height).toBe(1146);
    });

    it("promotes unsupported stubs and tables from DOM-captured docs and tables", async () => {
      const { board, importReport, warnings } = await convertMiroItemsToFiro(
        [
          {
            id: "doc-1",
            type: "unsupported",
            x: 100,
            y: 200,
            width: 800,
            height: 1000,
          },
          {
            id: "tbl-1",
            type: "table",
            x: 1200,
            y: 200,
            width: 600,
            height: 300,
          },
        ],
        {
          capturedDocs: [
            {
              widgetId: "doc-1",
              title: "Architecture",
              html: "<h1>Architecture</h1><p>Full body text</p>",
              plainText: "Architecture Full body text",
              source: "dom",
            },
            {
              id: "extra-doc",
              title: "Unlinked Note",
              html: "<p>Captured without ID</p>",
              plainText: "Captured without ID",
              source: "dom",
            },
          ],
          capturedTables: [
            {
              widgetId: "tbl-1",
              rows: [
                ["Item", "Owner"],
                ["Export", "Alex"],
              ],
              headerRow: true,
              source: "dom",
            },
          ],
        },
      );

      expect(importReport?.docsImported).toBe(2);
      const docText = board.elements.find((e) => e.id === "doc-1_text") as
        | { text?: string; richText?: unknown }
        | undefined;
      expect(docText?.text).toContain("Architecture");
      expect(docText?.text).toContain("Full body text");
      expect(docText?.richText).toBeDefined();

      const extraDocText = board.elements.find(
        (e) => e.id === "extra-doc_text",
      ) as { text?: string } | undefined;
      expect(extraDocText?.text).toContain("Captured without ID");

      const tableTexts = board.elements
        .filter((e) => e.type === "text" && String(e.id).startsWith("tbl-1"))
        .map((e) => String(e.text));
      expect(tableTexts).toEqual(
        expect.arrayContaining(["Item", "Owner", "Export", "Alex"]),
      );
      expect(warnings.some((w) => w.includes("Unlinked Note"))).toBe(true);
    });
  });
});

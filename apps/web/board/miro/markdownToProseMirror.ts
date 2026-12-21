/**
 * Zero-dependency Markdown -> ProseMirror JSON & plain text converter for
 * Miro Doc (`doc_format`) widgets fetched via Miro REST API v2.
 *
 * Supports headings (#..######), bold (**), italic (* / _), inline code (`),
 * links ([text](url)), bullet lists (- / *), numbered lists (1.), and paragraphs.
 */
import type { ProseMirrorDoc } from "@firo/schema";

import type { ProseMirrorMark, ProseMirrorTextNode } from "./htmlToProseMirror";

type ProseMirrorNode = ProseMirrorTextNode;

interface MarkdownParagraphNode {
  type: "paragraph";
  content?: ProseMirrorTextNode[];
}

function parseInlineMarkdown(text: string): {
  nodes: ProseMirrorNode[];
  plain: string;
} {
  const nodes: ProseMirrorNode[] = [];
  let plain = "";
  // Match links, bold, italic, or inline code in one pass
  const pattern =
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*|_([^_]+)_/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const slice = text.slice(lastIndex, match.index);
      nodes.push({ type: "text", text: slice });
      plain += slice;
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      const marks: ProseMirrorMark[] = [
        { type: "link", attrs: { href: match[2] } },
      ];
      nodes.push({ type: "text", text: match[1], marks });
      plain += match[1];
    } else if (match[3] !== undefined) {
      nodes.push({
        type: "text",
        text: match[3],
        marks: [{ type: "bold" }],
      });
      plain += match[3];
    } else if (match[4] !== undefined) {
      nodes.push({
        type: "text",
        text: match[4],
        marks: [{ type: "code" }],
      });
      plain += match[4];
    } else if (match[5] !== undefined || match[6] !== undefined) {
      const inner = match[5] ?? match[6]!;
      nodes.push({
        type: "text",
        text: inner,
        marks: [{ type: "italic" }],
      });
      plain += inner;
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    const rest = text.slice(lastIndex);
    nodes.push({ type: "text", text: rest });
    plain += rest;
  }

  return { nodes, plain };
}

export function miroMarkdownToProseMirror(
  markdown: string | undefined | null,
): {
  doc: ProseMirrorDoc;
  plainText: string;
} {
  if (!markdown || !markdown.trim()) {
    return {
      doc: { type: "doc", content: [{ type: "paragraph" }] },
      plainText: "",
    };
  }

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const content: MarkdownParagraphNode[] = [];
  const plainLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      plainLines.push("");
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const { nodes, plain } = parseInlineMarkdown(headingMatch[2]);
      content.push({
        type: "paragraph",
        content: nodes.map((n) => ({
          ...n,
          marks: [
            ...(n.marks ?? []),
            ...(n.marks?.some((m) => m.type === "bold")
              ? []
              : [{ type: "bold" as const }]),
          ],
        })),
      });
      plainLines.push(plain);
      continue;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s+(.+)$/);
    if (bulletMatch) {
      const indent = "  ".repeat(Math.floor(bulletMatch[1].length / 2));
      const { nodes, plain } = parseInlineMarkdown(bulletMatch[2]);
      const prefix = `${indent}• `;
      content.push({
        type: "paragraph",
        content: [{ type: "text", text: prefix }, ...nodes],
      });
      plainLines.push(`${prefix}${plain}`);
      continue;
    }

    const orderedMatch = rawLine.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (orderedMatch) {
      const indent = "  ".repeat(Math.floor(orderedMatch[1].length / 2));
      const { nodes, plain } = parseInlineMarkdown(orderedMatch[3]);
      const prefix = `${indent}${orderedMatch[2]}. `;
      content.push({
        type: "paragraph",
        content: [{ type: "text", text: prefix }, ...nodes],
      });
      plainLines.push(`${prefix}${plain}`);
      continue;
    }

    const { nodes, plain } = parseInlineMarkdown(trimmed);
    content.push({
      type: "paragraph",
      content: nodes.length > 0 ? nodes : undefined,
    });
    plainLines.push(plain);
  }

  return {
    doc: {
      type: "doc",
      content: content.length > 0 ? content : [{ type: "paragraph" }],
    } as ProseMirrorDoc,
    plainText: plainLines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  };
}

import { describe, expect, it } from "vitest";

import { miroMarkdownToProseMirror } from "../miro/markdownToProseMirror";

describe("miroMarkdownToProseMirror", () => {
  it("converts headings, bold, italic, links, and lists", () => {
    const md = [
      "# About Home ECG Devices",
      "",
      "Most devices are **adult-first** with *important* `limits`.",
      "- First item with [link](https://example.com)",
      "1. Numbered step",
    ].join("\n");

    const { doc, plainText } = miroMarkdownToProseMirror(md);
    expect(doc.type).toBe("doc");
    expect(plainText).toContain("About Home ECG Devices");
    expect(plainText).toContain("adult-first");
    expect(plainText).toContain("• First item with link");
    expect(plainText).toContain("1. Numbered step");

    // Heading paragraph gets bold mark
    const content = doc.content as Array<{
      content?: Array<{ marks?: Array<{ type: string }> }>;
    }>;
    const headingMarks = content[0].content?.[0].marks ?? [];
    expect(headingMarks.some((m) => m.type === "bold")).toBe(true);

    // Inline link mark preserved
    const bulletNode = content.find((n) =>
      (n.content ?? []).some((c) =>
        (c.marks ?? []).some((m) => m.type === "link"),
      ),
    );
    expect(bulletNode).toBeDefined();
  });

  it("returns minimal valid doc for empty input", () => {
    const { doc, plainText } = miroMarkdownToProseMirror("");
    expect(doc).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    expect(plainText).toBe("");
  });
});

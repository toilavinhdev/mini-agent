import { describe, expect, it } from "vitest";
import { renderInlineMarkdown, renderMarkdown } from "../../src/ui/tui/markdown.js";
import { visibleWidth } from "../../src/ui/tui/screen.js";

describe("markdown renderer", () => {
  it("renders headings, lists, code blocks, quotes and tables as plain text when color=false", () => {
    const markdown = [
      "# Title",
      "",
      "Some **bold** and *italic* and `code` and [link](https://example.com)",
      "",
      "- item one",
      "  - nested item",
      "1. first",
      "",
      "> a quote",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| a | 12 |",
    ].join("\n");
    const lines = renderMarkdown(markdown, false);
    const text = lines.join("\n");

    expect(text).toContain("Title");
    expect(text).not.toContain("# Title");
    expect(text).toContain("Some bold and italic and code and link (https://example.com)");
    expect(text).toContain("• item one");
    expect(text).toContain("  • nested item");
    expect(text).toContain("1. first");
    expect(text).toContain("│ a quote");
    expect(text).toContain("  # ts");
    expect(text).toContain("  const x = 1;");
    expect(text).toContain("| Name | Value |");
    expect(text).toContain("| a    | 12    |");
    expect(text).not.toContain("---");
    expect(text).not.toContain("**");
    expect(text).not.toContain("`");
  });

  it("adds ANSI styles for headings, inline formatting, code, links and table headers", () => {
    const lines = renderMarkdown(
      [
        "# Heading",
        "Use **bold**, *italic*, `code` and [docs](https://example.com)",
        "- item",
        "```",
        "echo hi",
        "```",
        "| A | B |",
        "| --- | --- |",
        "| 1 | 2 |",
      ].join("\n"),
      true,
    );
    const text = lines.join("\n");
    expect(text).toContain("\x1b[1;36mHeading\x1b[0m");
    expect(text).toContain("\x1b[1mbold\x1b[0m");
    expect(text).toContain("\x1b[3mitalic\x1b[0m");
    expect(text).toContain("\x1b[36mcode\x1b[0m");
    expect(text).toContain("\x1b[4;36mdocs\x1b[0m");
    expect(text).toContain("\x1b[2m(https://example.com)\x1b[0m");
    expect(text).toContain("\x1b[36m  echo hi\x1b[0m");
    expect(text).toContain("\x1b[1m");
  });

  it("renders inline markdown while keeping code content untouched", () => {
    expect(renderInlineMarkdown("**a** and `**b**`", false)).toBe("a and **b**");
  });

  it("produces lines whose visible width ignores ANSI codes", () => {
    const lines = renderMarkdown("# **Hello** world", true);
    expect(lines[0]).toContain("\x1b[");
    expect(visibleWidth(lines[0] ?? "")).toBe("Hello world".length);
  });
});

// Render markdown tối giản sang ANSI cho TUI: heading, list, code block, inline, bảng, link.
import { visibleWidth } from "./screen.js";

/** Bọc text bằng mã SGR nếu color bật. */
function style(text: string, code: string, color: boolean): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

/** Thay link markdown `[text](url)` bằng text + URL rút gọn (không lặp nếu giống nhau). */
function replaceLinks(text: string, color: boolean): string {
  return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => {
    if (label === url) {
      return style(label, "4;36", color);
    }
    return `${style(label, "4;36", color)} ${style(`(${url})`, "2", color)}`;
  });
}

/** Render inline markdown: code, bold, italic, link; giữ nguyên phần còn lại. */
export function renderInlineMarkdown(text: string, color = true): string {
  // Tách inline code ra placeholder để bold/italic/link không xử lý bên trong code.
  const codeParts: string[] = [];
  let result = text.replace(/`([^`]+)`/g, (_match, code: string) => {
    const index = codeParts.push(style(code, "36", color)) - 1;
    return `\uE000CODE${index}\uE001`;
  });

  result = replaceLinks(result, color);
  result = result.replace(/\*\*(.+?)\*\*/g, (_match, inner: string) => style(inner, "1", color));
  result = result.replace(/__(.+?)__/g, (_match, inner: string) => style(inner, "1", color));
  result = result.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, (_match, inner: string) =>
    style(inner, "3", color),
  );
  result = result.replace(/(?<!_)_(?!_)(.+?)(?<!_)_(?!_)/g, (_match, inner: string) =>
    style(inner, "3", color),
  );

  return result.replace(/\uE000CODE(\d+)\uE001/g, (_match, index: string) => {
    return codeParts[Number(index)] ?? "";
  });
}

/** Tách một dòng bảng markdown thành các cell đã trim. */
function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

/** Kiểm tra dòng phân cách của bảng markdown (`| --- | :---: |`). */
function isTableSeparator(line: string): boolean {
  if (!line.includes("-")) {
    return false;
  }
  const cells = parseTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/** Kiểm tra dòng có phải hàng bảng không (bắt đầu/kết thúc bằng `|`). */
function isTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2;
}

/** Format một bảng markdown thành các dòng căn cột; header được in đậm. */
function renderTableBlock(rows: string[][], headerRow: boolean, color: boolean): string[] {
  const columnCount = Math.max(...rows.map((row) => row.length));
  const widths = Array.from({ length: columnCount }, (_, col) => {
    return Math.max(...rows.map((row) => visibleWidth(row[col] ?? "")));
  });
  return rows.map((row, rowIndex) => {
    const cells: string[] = [];
    for (let col = 0; col < columnCount; col += 1) {
      const raw = row[col] ?? "";
      const inline = renderInlineMarkdown(raw, color);
      const pad = Math.max(0, (widths[col] ?? 0) - visibleWidth(inline));
      const cell = `${inline}${" ".repeat(pad)}`;
      cells.push(rowIndex === 0 && headerRow ? style(cell, "1", color) : cell);
    }
    return `| ${cells.join(" | ")} |`;
  });
}

/**
 * Render markdown tối giản thành các dòng có thể đưa vào TUI.
 * Hỗ trợ heading, bullet/numbered list, code fence, blockquote, horizontal rule,
 * bảng markdown và inline code/bold/italic/link.
 */
export function renderMarkdown(text: string, color = true): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inCodeBlock = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";

    // Code fence: giữ nguyên nội dung, indent 2 và tô màu code.
    if (/^\s*```/.test(line)) {
      const indent = line.match(/^\s*/)?.[0] ?? "";
      if (inCodeBlock) {
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        const codeLang = line.replace(/^\s*```/, "").trim();
        if (codeLang) {
          out.push(style(`${indent}  # ${codeLang}`, "2", color));
        }
      }
      continue;
    }
    if (inCodeBlock) {
      const indent = line.match(/^\s*/)?.[0] ?? "";
      out.push(style(`${indent}  ${line.trimStart()}`, "36", color));
      continue;
    }

    // Heading: bỏ dấu #, in đậm + màu theo cấp.
    const heading = line.match(/^\s*(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const content = renderInlineMarkdown(heading[2] ?? "", color);
      const code = level === 1 ? "1;36" : level === 2 ? "1;33" : "1";
      out.push(style(content, code, color));
      continue;
    }

    // Horizontal rule.
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(style("─".repeat(20), "2", color));
      continue;
    }

    // Bảng markdown: cần dòng kế tiếp là separator.
    if (isTableRow(line) && index + 1 < lines.length && isTableSeparator(lines[index + 1] ?? "")) {
      const rows: string[][] = [parseTableRow(line)];
      index += 1; // bỏ dòng separator
      let cursor = index + 1;
      while (cursor < lines.length && isTableRow(lines[cursor] ?? "")) {
        rows.push(parseTableRow(lines[cursor] ?? ""));
        cursor += 1;
      }
      out.push(...renderTableBlock(rows, true, color));
      index = cursor - 1;
      continue;
    }

    // Blockquote.
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      out.push(style(`│ ${renderInlineMarkdown(quote[1] ?? "", color)}`, "2", color));
      continue;
    }

    // Bullet list (giữ indent cho list lồng nhau).
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      const indent = bullet[1] ?? "";
      const marker = style("•", "36", color);
      out.push(`${indent}${marker} ${renderInlineMarkdown(bullet[2] ?? "", color)}`);
      continue;
    }

    // Numbered list.
    const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/);
    if (numbered) {
      const indent = numbered[1] ?? "";
      const marker = style(`${numbered[2]}.`, "36", color);
      out.push(`${indent}${marker} ${renderInlineMarkdown(numbered[3] ?? "", color)}`);
      continue;
    }

    out.push(renderInlineMarkdown(line, color));
  }

  return out;
}

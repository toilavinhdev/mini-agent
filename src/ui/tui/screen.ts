// Screen buffer thuần ANSI cho TUI tối giản: sinh mảng dòng từ state, không phụ thuộc terminal thật.

export interface TuiHeaderState {
  model: string;
  workspace: string;
  git?: { branch: string; dirty: boolean } | null;
  planMode: boolean;
  costUsd: number;
  contextTokens: number;
  maxContextTokens: number;
}

export interface TuiStatusState {
  phase: "idle" | "model" | "tool" | "permission" | "cancelled";
  text: string;
}

export interface TuiApprovalState {
  summary: string;
  preview?: string;
}

// Gợi ý lệnh `/...` hiển thị phía trên dòng input.
export interface TuiCommandSuggestion {
  name: string;
  description: string;
}

export interface TuiSuggestionsState {
  items: TuiCommandSuggestion[];
  selectedIndex: number;
}

export interface TuiInputState {
  value: string;
  /** Vị trí con trỏ tính theo code point (khớp Array.from). */
  cursor: number;
}

export interface TuiScreenState {
  width: number;
  height: number;
  header: TuiHeaderState;
  outputLines: string[];
  status: TuiStatusState;
  input: TuiInputState;
  approval?: TuiApprovalState | null;
  suggestions?: TuiSuggestionsState | null;
  scrollOffset?: number;
  spinnerFrame?: string;
  color?: boolean;
}

export interface BuiltScreen {
  lines: string[];
  cursor: { row: number; col: number };
  maxScrollOffset: number;
}

export const MIN_TUI_WIDTH = 40;
export const MIN_TUI_HEIGHT = 10;
export const TUI_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Token ANSI hoặc ký tự đơn để đo/wrap mà không tính mã màu vào độ rộng. */
type AnsiToken = { type: "ansi"; value: string } | { type: "char"; value: string };

/** Tách chuỗi thành token ANSI (zero-width) và ký tự hiển thị. */
function tokenizeAnsi(text: string): AnsiToken[] {
  const tokens: AnsiToken[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(ANSI_PATTERN)) {
    const matchIndex = match.index ?? 0;
    for (const char of Array.from(text.slice(lastIndex, matchIndex))) {
      tokens.push({ type: "char", value: char });
    }
    tokens.push({ type: "ansi", value: match[0] });
    lastIndex = matchIndex + match[0].length;
  }
  for (const char of Array.from(text.slice(lastIndex))) {
    tokens.push({ type: "char", value: char });
  }
  return tokens;
}

/** Cập nhật trạng thái mã màu SGR đang active sau khi gặp token ANSI. */
function updateActiveAnsi(active: string, ansi: string): string {
  if (ansi === "\x1b[0m" || ansi === "\x1b[m") {
    return "";
  }
  if (ansi.startsWith("\x1b[") && ansi.endsWith("m")) {
    return active + ansi;
  }
  return active;
}

/** Đếm độ rộng hiển thị (bỏ qua mã ANSI) để canh dòng theo cột. */
export function visibleWidth(text: string): number {
  return Array.from(text.replace(ANSI_PATTERN, "")).length;
}

/** Cắt/pad một dòng thành đúng `width` ký tự hiển thị, giữ ANSI và dùng dấu … khi bị cắt. */
export function fitLine(text: string, width: number): string {
  if (width <= 0) {
    return "";
  }
  const tokens = tokenizeAnsi(text);
  let visible = 0;
  let finalActive = "";
  for (const token of tokens) {
    if (token.type === "char") {
      visible += 1;
    } else {
      finalActive = updateActiveAnsi(finalActive, token.value);
    }
  }
  if (visible <= width) {
    // Reset style trước padding để màu không lem sang phần khoảng trắng.
    const reset = finalActive ? "\x1b[0m" : "";
    return `${text}${reset}${" ".repeat(width - visible)}`;
  }
  if (width === 1) {
    return "…";
  }

  const target = width - 1;
  let output = "";
  let kept = 0;
  let activeAnsi = "";
  for (const token of tokens) {
    if (kept >= target) {
      break;
    }
    if (token.type === "ansi") {
      activeAnsi = updateActiveAnsi(activeAnsi, token.value);
      output += token.value;
    } else {
      output += token.value;
      kept += 1;
    }
  }
  return `${output}…${activeAnsi ? "\x1b[0m" : ""}`;
}

/** Wrap một dòng văn bản (có ANSI) thành các dòng không vượt quá `width`, giữ dòng trống. */
export function wrapLine(text: string, width: number): string[] {
  const safeWidth = Math.max(1, width);
  const result: string[] = [];
  for (const rawLine of text.split("\n")) {
    const tokens = tokenizeAnsi(rawLine);
    if (tokens.length === 0) {
      result.push("");
      continue;
    }
    let current = "";
    let count = 0;
    let activeAnsi = "";
    let hasVisible = false;
    for (const token of tokens) {
      if (token.type === "ansi") {
        activeAnsi = updateActiveAnsi(activeAnsi, token.value);
        current += token.value;
        continue;
      }
      if (count >= safeWidth) {
        // Xuống dòng mềm: đóng style ở dòng cũ và mở lại ở dòng mới.
        result.push(`${current}${activeAnsi ? "\x1b[0m" : ""}`);
        current = activeAnsi;
        count = 0;
      }
      current += token.value;
      count += 1;
      hasVisible = true;
    }
    result.push(hasVisible || current.length > 0 ? current : "");
  }
  return result.length > 0 ? result : [""];
}

/** Bọc text bằng mã màu ANSI nếu color bật. */
function colorize(text: string, code: string, color: boolean): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

/** Tạo chuỗi header ngắn gọn với model, workspace, git, plan, cost và context. */
export function formatHeader(header: TuiHeaderState): string {
  const git = header.git ? `${header.git.branch}${header.git.dirty ? "*" : ""}` : "-";
  // Ưu tiên các trạng thái quan trọng trước để không bị cắt khi terminal hẹp.
  return [
    "mini-agent",
    `model=${header.model}`,
    `plan=${header.planMode ? "ON" : "OFF"}`,
    `cost=$${header.costUsd.toFixed(4)}`,
    `ctx=${header.contextTokens}/${header.maxContextTokens}`,
    `git=${git}`,
    `ws=${header.workspace}`,
  ].join(" | ");
}

/** Dựng các dòng panel xin phép (summary + preview + hint), giới hạn theo chiều cao. */
function buildApprovalLines(
  approval: TuiApprovalState,
  width: number,
  maxLines: number,
  color: boolean,
): string[] {
  const summaryLine = colorize(
    fitLine(`Permission required: ${approval.summary}`, width),
    "33",
    color,
  );
  const hintLine = colorize(fitLine("[y] allow  [n/Esc] deny", width), "33", color);
  if (maxLines <= 2) {
    return [summaryLine, hintLine].slice(0, Math.max(1, maxLines));
  }
  const maxPreviewLines = maxLines - 2;
  const previewLines: string[] = [];
  if (approval.preview) {
    const wrapped = approval.preview.split(/\r?\n/).flatMap((line) => wrapLine(line, width));
    if (wrapped.length > maxPreviewLines) {
      const keep = Math.max(0, maxPreviewLines - 1);
      previewLines.push(...wrapped.slice(0, keep).map((line) => fitLine(line, width)));
      if (maxPreviewLines >= 1) {
        previewLines.push(fitLine("... (preview truncated)", width));
      }
    } else {
      previewLines.push(...wrapped.map((line) => fitLine(line, width)));
    }
  }
  return [
    summaryLine,
    ...previewLines.slice(0, maxPreviewLines).map((line) => colorize(line, "33", color)),
    hintLine,
  ];
}

/**
 * Dựng panel gợi ý lệnh `/...`: cửa sổ quanh item đang chọn, tối đa maxLines,
 * marker `>` cho item được chọn và mô tả ngắn bên cạnh.
 */
function buildSuggestionLines(
  suggestions: TuiSuggestionsState,
  width: number,
  maxLines: number,
  color: boolean,
): string[] {
  const items = suggestions.items;
  if (items.length === 0 || maxLines <= 0) {
    return [];
  }
  const selected = Math.max(0, Math.min(suggestions.selectedIndex, items.length - 1));
  const visibleCount = Math.min(maxLines, items.length);
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(visibleCount / 2), items.length - visibleCount),
  );
  const lines: string[] = [];
  for (let index = windowStart; index < windowStart + visibleCount; index += 1) {
    const item = items[index];
    if (!item) {
      continue;
    }
    const marker = index === selected ? "> " : "  ";
    const label = `/${item.name}`.padEnd(12);
    const plain = fitLine(`${marker}${label} ${item.description}`, width);
    lines.push(index === selected ? colorize(plain, "7;36", color) : plain);
  }
  return lines;
}

/** Dựng dòng input có cửa sổ cuộn ngang quanh con trỏ; trả dòng đã pad và cột con trỏ. */
function buildInputLine(
  input: TuiInputState,
  width: number,
  color: boolean,
): { line: string; cursorCol: number } {
  const chars = Array.from(input.value);
  const cursor = Math.max(0, Math.min(input.cursor, chars.length));
  const available = Math.max(1, width - 2);
  let start = 0;
  if (chars.length > available) {
    start = Math.max(0, Math.min(cursor - available + 1, chars.length - available));
  }
  const windowed = chars.slice(start, start + available).join("");
  const plain = fitLine(`> ${windowed}`, width);
  const line = color ? `\x1b[36m> \x1b[0m${plain.slice(2)}` : plain;
  const cursorCol = Math.min(width - 1, 2 + Math.max(0, cursor - start));
  return { line, cursorCol };
}

/**
 * Sinh toàn bộ khung màn hình (header, viewport cuộn, approval panel, status, input).
 * Hàm thuần: cùng state luôn cho cùng mảng dòng, dùng cho render thật và test snapshot.
 */
export function buildScreen(state: TuiScreenState): BuiltScreen {
  const width = Math.max(1, Math.floor(state.width));
  const height = Math.max(1, Math.floor(state.height));
  const color = state.color ?? false;

  // Terminal quá nhỏ: báo gọn thay vì vẽ layout vỡ.
  if (width < MIN_TUI_WIDTH || height < MIN_TUI_HEIGHT) {
    const message = fitLine(`Terminal too small (min ${MIN_TUI_WIDTH}x${MIN_TUI_HEIGHT})`, width);
    const lines = [
      message,
      ...Array.from({ length: Math.max(0, height - 1) }, () => " ".repeat(width)),
    ];
    return { lines: lines.slice(0, height), cursor: { row: 0, col: 0 }, maxScrollOffset: 0 };
  }

  const headerLine = colorize(fitLine(formatHeader(state.header), width), "36", color);
  const separator = colorize("─".repeat(width), "2", color);

  // Panel approval (nếu có) chiếm tối đa height - 5 dòng để viewport còn ít nhất 1 dòng.
  const maxApprovalLines = Math.max(2, height - 5);
  const approvalLines = state.approval
    ? buildApprovalLines(state.approval, width, maxApprovalLines, color)
    : [];
  // Gợi ý lệnh và approval không xuất hiện cùng lúc; ưu tiên approval nếu có.
  const maxSuggestionLines = Math.max(
    1,
    Math.min(6, height - 2 - approvalLines.length - 1 - 1 - 1),
  );
  const suggestionLines =
    !state.approval && state.suggestions && state.suggestions.items.length > 0
      ? buildSuggestionLines(state.suggestions, width, maxSuggestionLines, color)
      : [];
  const viewportHeight = Math.max(
    1,
    height - 2 - approvalLines.length - suggestionLines.length - 1 - 1,
  );

  // Wrap toàn bộ log và lấy cửa sổ hiển thị theo scrollOffset (0 = follow tail).
  const wrapped = state.outputLines.flatMap((line) => wrapLine(line, width));
  const maxScrollOffset = Math.max(0, wrapped.length - viewportHeight);
  const offset = Math.max(0, Math.min(state.scrollOffset ?? 0, maxScrollOffset));
  const end = wrapped.length - offset;
  const start = Math.max(0, end - viewportHeight);
  const viewport = wrapped.slice(start, end);
  while (viewport.length < viewportHeight) {
    viewport.push("");
  }
  const viewportLines = viewport.map((line) => fitLine(line, width));

  // Status line: spinner khi đang chạy, thêm chỉ báo scroll nếu đang xem log cũ.
  const frame = state.spinnerFrame ?? TUI_SPINNER_FRAMES[0] ?? "*";
  const statusText = state.status.phase === "idle" ? "idle" : `${frame} ${state.status.text}`;
  const scrollHint = offset > 0 ? ` [scroll ↑${offset}]` : "";
  const statusColor =
    state.status.phase === "idle"
      ? "2"
      : state.status.phase === "permission"
        ? "35"
        : state.status.phase === "cancelled"
          ? "31"
          : "33";
  const statusLine = colorize(fitLine(`${statusText}${scrollHint}`, width), statusColor, color);

  const inputBuilt = buildInputLine(state.input, width, color);

  // Mỗi dòng đã được fit đúng width trước khi bọc ANSI; không fit lại kẻo đếm sai mã màu.
  const lines = [
    headerLine,
    separator,
    ...viewportLines,
    ...approvalLines,
    ...suggestionLines,
    statusLine,
    inputBuilt.line,
  ];
  const cursorRow = Math.max(0, lines.length - 1);

  return {
    lines: lines.slice(0, height),
    cursor: { row: cursorRow, col: inputBuilt.cursorCol },
    maxScrollOffset,
  };
}

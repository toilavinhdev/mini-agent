// TUI tối giản: alternate screen, raw input, render event stream và panel xin phép.
import { emitKeypressEvents } from "node:readline";
import type { AgentEvent } from "../../agent/events.js";
import type { TurnResult } from "../../agent/loop.js";
import type { ApprovalDecision, PermissionRequest } from "../../permission/index.js";
import type { UiCommand } from "../command.js";
import {
  commitInput,
  createInputState,
  reduceKey,
  type InputState,
  type KeyAction,
  type TuiKey,
} from "./keys.js";
import { renderMarkdown } from "./markdown.js";
import {
  buildScreen,
  TUI_SPINNER_FRAMES,
  type TuiApprovalState,
  type TuiHeaderState,
  type TuiScreenState,
  type TuiStatusState,
  type TuiSuggestionsState,
} from "./screen.js";

export interface TuiAppOptions {
  input: NodeJS.ReadableStream & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => void;
    resume?: () => void;
  };
  output: NodeJS.WritableStream & {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
  };
  runTurn: (input: string, signal: AbortSignal) => Promise<TurnResult>;
  getHeader: () => TuiHeaderState;
  commands?: UiCommand[];
  color?: boolean;
  /** Render markdown cho text assistant (mặc định bật). */
  markdown?: boolean;
  /** Ghi đè kích thước cho test (mặc định lấy từ output.columns/rows). */
  width?: number;
  height?: number;
  spinnerIntervalMs?: number;
}

const MAX_TOOL_RESULT_LINES = 120;

/** Rút gọn arguments của tool call thành một dòng ngắn cho viewport. */
function summarizeArgs(args: unknown): string {
  if (args === undefined) {
    return "";
  }
  let text: string;
  try {
    text = JSON.stringify(args);
  } catch {
    text = String(args);
  }
  return text.length > 120 ? `${text.slice(0, 120)}...` : text;
}

/**
 * Ứng dụng TUI tối giản: nhận keypress, vẽ screen buffer, render AgentEvent,
 * hiển thị panel xin phép và tái dùng runTurn/commands của CLI.
 */
export class TuiApp {
  private readonly options: TuiAppOptions;
  private readonly color: boolean;
  private readonly commands: UiCommand[];
  private readonly outputLines: string[] = [];
  private inputState: InputState = createInputState();
  private status: TuiStatusState = { phase: "idle", text: "" };
  private approval: TuiApprovalState | null = null;
  private scrollOffset = 0;
  private spinnerIndex = 0;
  private busy = false;
  private closed = false;
  private idleInterrupts = 0;
  private suggestionIndex = 0;
  private suggestionsHidden = false;
  private streamLine = "";
  private streamRawText = "";
  private streamStartIndex?: number;
  private currentController?: AbortController;
  private pendingPermission?: (decision: ApprovalDecision) => void;
  private startResolve?: () => void;
  private spinnerTimer?: NodeJS.Timeout;
  private readonly keypressListener: (str: string | undefined, key: TuiKey) => void;
  private readonly resizeListener: () => void;

  /** Khởi tạo app TUI; chưa vào alternate screen cho tới khi gọi `start()`. */
  constructor(options: TuiAppOptions) {
    this.options = options;
    this.color = options.color ?? Boolean(options.output.isTTY);
    this.commands = options.commands ?? [];
    this.keypressListener = (str, key) => this.handleKey(str, key);
    this.resizeListener = () => this.render();
  }

  /** Bắt đầu TUI: bật raw mode, vào alternate screen, render khung đầu và chờ đóng. */
  start(): Promise<void> {
    emitKeypressEvents(this.options.input);
    this.options.input.on("keypress", this.keypressListener);
    this.options.output.on("resize", this.resizeListener);
    this.options.input.setRawMode?.(true);
    this.options.input.resume?.();
    this.options.output.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?25h");
    this.render();
    const interval = this.options.spinnerIntervalMs ?? 90;
    this.spinnerTimer = setInterval(() => {
      if (this.closed) {
        return;
      }
      this.spinnerIndex = (this.spinnerIndex + 1) % TUI_SPINNER_FRAMES.length;
      if (this.status.phase !== "idle") {
        this.render();
      }
    }, interval);
    this.spinnerTimer.unref?.();
    return new Promise<void>((resolve) => {
      this.startResolve = resolve;
    });
  }

  /** Đóng TUI sạch: dừng timer, gỡ listener, thoát alternate screen và trả terminal lại. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = undefined;
    }
    this.options.input.removeListener("keypress", this.keypressListener);
    this.options.output.removeListener("resize", this.resizeListener);
    this.options.input.setRawMode?.(false);
    this.resolvePendingPermission("deny");
    this.currentController?.abort();
    this.options.output.write("\x1b[?25h\x1b[?1049l");
    this.startResolve?.();
    this.startResolve = undefined;
  }

  /** Cho biết app đang chạy turn/lệnh hay không. */
  get isBusy(): boolean {
    return this.busy;
  }

  /** Kích thước terminal hiện tại (ưu tiên cấu hình test override). */
  private getDimensions(): { width: number; height: number } {
    const out = this.options.output as NodeJS.WriteStream;
    return {
      width: Math.max(1, this.options.width ?? out.columns ?? 80),
      height: Math.max(1, this.options.height ?? out.rows ?? 24),
    };
  }

  /** Danh sách lệnh gợi ý gồm builtin (/help, /exit) và lệnh mở rộng từ CLI. */
  private allCommands(): Array<{ name: string; description: string }> {
    const items: Array<{ name: string; description: string }> = [
      { name: "help", description: "Show this help" },
      { name: "exit", description: "Exit the agent" },
    ];
    const seen = new Set(items.map((item) => item.name));
    for (const command of this.commands) {
      if (!seen.has(command.name)) {
        items.push({ name: command.name, description: command.description });
        seen.add(command.name);
      }
    }
    return items;
  }

  /**
   * Trả danh sách gợi ý `/...` đang khớp với input hiện tại, hoặc null nếu không
   * phải đang gõ tên lệnh (có khoảng trắng/không bắt đầu bằng `/`) hoặc đã bị Esc ẩn.
   */
  private getCommandSuggestions(): TuiSuggestionsState | null {
    if (this.suggestionsHidden) {
      return null;
    }
    const trimmedStart = this.inputState.value.trimStart();
    if (!trimmedStart.startsWith("/")) {
      return null;
    }
    const prefix = trimmedStart.slice(1);
    if (/\s/.test(prefix)) {
      return null;
    }
    const items = this.allCommands().filter((item) =>
      item.name.toLowerCase().startsWith(prefix.toLowerCase()),
    );
    if (items.length === 0) {
      return null;
    }
    return {
      items,
      selectedIndex: Math.max(0, Math.min(this.suggestionIndex, items.length - 1)),
    };
  }

  /** Di chuyển item đang chọn trong panel gợi ý (vòng tròn). */
  private moveSuggestion(suggestions: TuiSuggestionsState, delta: number): void {
    const count = suggestions.items.length;
    this.suggestionIndex = (suggestions.selectedIndex + delta + count) % count;
    this.render();
  }

  /** Gán giá trị input và đặt con trỏ cuối dòng (dùng khi complete lệnh). */
  private setInputValue(value: string): void {
    this.inputState = {
      ...this.inputState,
      value,
      cursor: Array.from(value).length,
    };
  }

  /** Dựng state thuần để giao cho screen builder. */
  private buildScreenState(): TuiScreenState {
    const { width, height } = this.getDimensions();
    return {
      width,
      height,
      header: this.options.getHeader(),
      outputLines: this.outputLines,
      status: this.status,
      input: { value: this.inputState.value, cursor: this.inputState.cursor },
      approval: this.approval,
      suggestions: this.getCommandSuggestions(),
      scrollOffset: this.scrollOffset,
      spinnerFrame: TUI_SPINNER_FRAMES[this.spinnerIndex] ?? "*",
      color: this.color,
    };
  }

  /** Vẽ lại toàn bộ màn hình và đặt con trỏ về dòng input. */
  private render(): void {
    if (this.closed) {
      return;
    }
    const screen = buildScreen(this.buildScreenState());
    this.scrollOffset = Math.min(this.scrollOffset, screen.maxScrollOffset);
    const body = screen.lines.join("\r\n");
    this.options.output.write(
      `\x1b[H${body}\x1b[${screen.cursor.row + 1};${screen.cursor.col + 1}H`,
    );
  }

  /** Trả về các dòng màn hình hiện tại dạng plain/ANSI (dùng cho test/debug). */
  getScreenLines(): string[] {
    return buildScreen(this.buildScreenState()).lines;
  }

  /** Thêm một hoặc nhiều dòng vào cuối log hội thoại và vẽ lại. */
  appendLines(lines: string[]): void {
    this.outputLines.push(...lines);
    this.render();
  }

  /** Thêm text (có thể nhiều dòng) vào log hội thoại. */
  private pushText(text: string): void {
    this.outputLines.push(...text.split(/\r?\n/));
  }

  /** Render text assistant theo markdown (hoặc giữ raw nếu tắt markdown). */
  private renderAssistantLines(text: string): string[] {
    if (this.options.markdown === false) {
      return text.split(/\r?\n/);
    }
    return renderMarkdown(text, this.color);
  }

  /** Thêm delta stream; tách dòng khi gặp newline và nhớ vị trí bắt đầu để thay markdown. */
  private appendStreamDelta(text: string): void {
    if (text.length === 0) {
      return;
    }
    if (this.streamStartIndex === undefined) {
      this.streamStartIndex = this.outputLines.length;
    }
    this.streamRawText += text;
    for (const char of Array.from(text)) {
      if (char === "\r") {
        continue;
      }
      if (char === "\n") {
        this.outputLines.push(this.streamLine);
        this.streamLine = "";
      } else {
        this.streamLine += char;
      }
    }
  }

  /** Xả phần stream còn dở thành một dòng hoàn chỉnh. */
  private flushStreamLine(): void {
    if (this.streamLine.length > 0) {
      this.outputLines.push(this.streamLine);
      this.streamLine = "";
    }
  }

  /** Render một AgentEvent vào viewport/status/header. */
  handleEvent(event: AgentEvent): void {
    if (this.closed) {
      return;
    }
    switch (event.type) {
      case "turn_start":
        this.status = { phase: "model", text: "thinking" };
        break;
      case "model_start":
        this.status = { phase: "model", text: `model step ${event.step}` };
        break;
      case "text_delta":
        this.appendStreamDelta(event.text);
        break;
      case "model_end": {
        this.flushStreamLine();
        if (event.streamed) {
          // Thay các dòng raw đã stream bằng bản render markdown hoàn chỉnh.
          const start = this.streamStartIndex ?? this.outputLines.length;
          const count = this.outputLines.length - start;
          const fullText = this.streamRawText || event.response.text;
          const rendered = fullText.trim().length > 0 ? this.renderAssistantLines(fullText) : [];
          this.outputLines.splice(start, count, ...rendered);
        } else if (event.response.text.trim().length > 0) {
          this.outputLines.push(...this.renderAssistantLines(event.response.text));
        }
        this.streamRawText = "";
        this.streamStartIndex = undefined;
        break;
      }
      case "model_retry":
        this.status = { phase: "model", text: `retry ${event.attempt}` };
        this.pushText(
          `[retry ${event.attempt}] step ${event.step} ${event.kind}: ${event.error} (wait ${event.delayMs}ms)`,
        );
        break;
      case "context_compacted":
        this.pushText(
          `[context] compacted tokens ${event.tokensBefore} -> ${event.tokensAfter} (dropped tools: ${event.droppedToolResults}, summarized: ${event.summarized})`,
        );
        break;
      case "tool_call":
        this.status = { phase: "tool", text: `tool ${event.call.name}` };
        this.pushText(`-> ${event.call.name}(${summarizeArgs(event.call.arguments)})`);
        break;
      case "tool_result": {
        this.pushText(`<- ${event.call.name} [${event.result.status}]`);
        const lines = event.result.content.split(/\r?\n/);
        const capped =
          lines.length > MAX_TOOL_RESULT_LINES
            ? [
                ...lines.slice(0, MAX_TOOL_RESULT_LINES),
                `... (${lines.length - MAX_TOOL_RESULT_LINES} more lines)`,
              ]
            : lines;
        for (const line of capped) {
          this.outputLines.push(`  ${line}`);
        }
        break;
      }
      case "turn_end": {
        this.flushStreamLine();
        this.status = { phase: "idle", text: "" };
        const parts = [
          `reason=${event.reason}`,
          `steps=${event.steps}`,
          `tokens=${event.usage.inputTokens}/${event.usage.outputTokens}`,
          `cost=$${event.usage.costUsd.toFixed(6)}`,
          `session=$${event.sessionUsage.costUsd.toFixed(6)}`,
        ];
        if (event.error) {
          parts.push(`error=${event.error}`);
        }
        this.pushText(`[done] ${parts.join(" ")}`);
        break;
      }
    }
    this.render();
  }

  /** Hiển thị panel xin phép và trả Promise chờ người dùng bấm y/Y hoặc phím khác. */
  requestPermission(request: PermissionRequest): Promise<ApprovalDecision> {
    if (this.closed) {
      return Promise.resolve("deny");
    }
    this.approval = {
      summary: request.summary,
      ...(request.preview !== undefined ? { preview: request.preview } : {}),
    };
    this.status = { phase: "permission", text: "waiting for approval" };
    this.render();
    return new Promise<ApprovalDecision>((resolve) => {
      this.pendingPermission = resolve;
    });
  }

  /** Giải quyết permission đang chờ (nếu có) và xóa panel. */
  private resolvePendingPermission(decision: ApprovalDecision): void {
    const resolve = this.pendingPermission;
    this.pendingPermission = undefined;
    this.approval = null;
    resolve?.(decision);
  }

  /** Xử lý phím khi đang chờ duyệt permission: chỉ y/Y allow, còn lại deny. */
  private handleApprovalKey(str: string | undefined, key: TuiKey): void {
    if (key.ctrl && key.name === "c") {
      this.resolvePendingPermission("deny");
      this.handleInterrupt();
      this.render();
      return;
    }
    const answer = (str ?? "").toLowerCase();
    this.resolvePendingPermission(answer === "y" ? "allow" : "deny");
    if (this.busy) {
      this.status = { phase: "model", text: "working" };
    }
    this.render();
  }

  /** Cuộn viewport theo action; dùng maxScrollOffset tính từ screen hiện tại. */
  private applyScroll(
    action: Extract<
      KeyAction,
      { type: "scroll_up" | "scroll_down" | "scroll_top" | "scroll_bottom" }
    >,
  ): void {
    const screen = buildScreen(this.buildScreenState());
    const page = Math.max(1, Math.floor(this.getDimensions().height / 2));
    switch (action.type) {
      case "scroll_up":
        this.scrollOffset = Math.min(screen.maxScrollOffset, this.scrollOffset + page);
        break;
      case "scroll_down":
        this.scrollOffset = Math.max(0, this.scrollOffset - page);
        break;
      case "scroll_top":
        this.scrollOffset = screen.maxScrollOffset;
        break;
      case "scroll_bottom":
        this.scrollOffset = 0;
        break;
    }
    this.render();
  }

  /** Lưu input hiện tại thành history, xóa dòng nhập và chạy turn/command. */
  private async submitInput(): Promise<void> {
    if (this.busy) {
      return;
    }
    const raw = this.inputState.value;
    const trimmed = raw.trim();
    this.inputState = commitInput(this.inputState);
    this.suggestionIndex = 0;
    this.suggestionsHidden = false;
    if (trimmed.length === 0) {
      this.render();
      return;
    }
    this.scrollOffset = 0;
    if (trimmed.startsWith("/")) {
      await this.runCommand(trimmed);
      return;
    }

    this.busy = true;
    this.status = { phase: "model", text: "thinking" };
    this.pushText(`› ${trimmed}`);
    this.render();
    const controller = new AbortController();
    this.currentController = controller;
    try {
      await this.options.runTurn(trimmed, controller.signal);
    } catch (error) {
      this.pushText(`[error] ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
      this.currentController = undefined;
      this.resolvePendingPermission("deny");
      this.status = { phase: "idle", text: "" };
      this.flushStreamLine();
      this.streamRawText = "";
      this.streamStartIndex = undefined;
      this.render();
    }
  }

  /** Text hướng dẫn /help gồm builtin, lệnh mở rộng và phím tắt TUI. */
  private helpText(): string {
    const lines = ["Commands:"];
    lines.push("  /help       Show this help");
    lines.push("  /exit       Exit the agent");
    for (const command of this.commands) {
      lines.push(`  /${command.name.padEnd(10)} ${command.description}`);
    }
    lines.push(
      "Keys: Enter submit, Up/Down history, PgUp/PgDn/Home/End scroll, Ctrl+C cancel/exit, Ctrl+D exit, Ctrl+L redraw",
    );
    return lines.join("\n");
  }

  /** Chạy lệnh REPL trong TUI; lệnh mở rộng dùng chung command registry với CLI. */
  private async runCommand(line: string): Promise<void> {
    const rawCommand = line.split(/\s+/)[0]?.toLowerCase() ?? "";
    const args = line.slice(rawCommand.length).trim();
    this.busy = true;
    try {
      if (rawCommand === "/help") {
        this.pushText(this.helpText());
        return;
      }
      if (rawCommand === "/exit" || rawCommand === "/quit") {
        this.close();
        return;
      }
      const name = rawCommand.startsWith("/") ? rawCommand.slice(1) : rawCommand;
      const command = this.commands.find((entry) => entry.name === name);
      if (!command) {
        this.pushText(`Unknown command: ${rawCommand}. Type /help for commands.`);
        return;
      }
      await command.run(args);
    } catch (error) {
      this.pushText(`[error] ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (!this.closed) {
        this.busy = false;
        this.status = { phase: "idle", text: "" };
        this.render();
      }
    }
  }

  /** Ctrl+C: đang chạy turn thì abort; rảnh lần đầu cảnh báo, lần 2 thoát. */
  private handleInterrupt(): void {
    if (this.closed) {
      return;
    }
    if (this.busy) {
      this.resolvePendingPermission("deny");
      this.currentController?.abort();
      this.idleInterrupts = 0;
      this.status = { phase: "cancelled", text: "cancelling current turn" };
      this.pushText("^C cancelling current turn...");
      this.render();
      return;
    }
    if (this.idleInterrupts >= 1) {
      this.close();
      return;
    }
    this.idleInterrupts = 1;
    this.pushText("Press Ctrl+C again to exit.");
    this.render();
  }

  /** Xử lý một keypress: ưu tiên panel permission, rồi chế độ busy, rồi input thường. */
  handleKey(str: string | undefined, key: TuiKey = {}): void {
    if (this.closed) {
      return;
    }
    if (this.pendingPermission) {
      this.handleApprovalKey(str, key);
      return;
    }
    if (this.busy) {
      if (key.ctrl && key.name === "c") {
        this.handleInterrupt();
        return;
      }
      if (key.ctrl && key.name === "l") {
        this.render();
        return;
      }
      if (
        key.name === "pageup" ||
        key.name === "pagedown" ||
        key.name === "home" ||
        key.name === "end"
      ) {
        this.applyScroll({
          type:
            key.name === "pageup"
              ? "scroll_up"
              : key.name === "pagedown"
                ? "scroll_down"
                : key.name === "home"
                  ? "scroll_top"
                  : "scroll_bottom",
        });
      }
      return;
    }

    // Khi đang gõ `/...` và có gợi ý: Up/Down chọn, Tab/Enter chấp nhận, Esc ẩn.
    const activeSuggestions = this.getCommandSuggestions();
    if (activeSuggestions) {
      if (key.name === "escape") {
        this.suggestionsHidden = true;
        this.render();
        return;
      }
      if (key.name === "up") {
        this.moveSuggestion(activeSuggestions, -1);
        return;
      }
      if (key.name === "down") {
        this.moveSuggestion(activeSuggestions, 1);
        return;
      }
      if (key.name === "tab") {
        const selected = activeSuggestions.items[activeSuggestions.selectedIndex];
        if (selected) {
          this.setInputValue(`/${selected.name} `);
          this.suggestionIndex = 0;
          this.render();
        }
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        const selected = activeSuggestions.items[activeSuggestions.selectedIndex];
        if (selected) {
          this.setInputValue(`/${selected.name}`);
          this.suggestionIndex = 0;
          void this.submitInput();
          return;
        }
      }
    }

    const previousValue = this.inputState.value;
    const result = reduceKey(this.inputState, str, key);
    this.inputState = result.state;
    if (result.state.value !== previousValue) {
      // Input đổi (gõ/xóa/history) thì mở lại gợi ý và chọn item đầu tiên.
      this.suggestionIndex = 0;
      this.suggestionsHidden = false;
    }
    const action = result.action;
    switch (action.type) {
      case "submit":
        void this.submitInput();
        return;
      case "interrupt":
        this.handleInterrupt();
        return;
      case "exit":
        this.close();
        return;
      case "redraw":
        this.render();
        return;
      case "scroll_up":
      case "scroll_down":
      case "scroll_top":
      case "scroll_bottom":
        this.applyScroll(action);
        return;
      case "none":
        this.render();
        return;
    }
  }
}

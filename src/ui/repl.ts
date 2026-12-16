import { createInterface, type Interface } from "node:readline";
import type { TurnResult } from "../agent/loop.js";
import type { ApprovalDecision, PermissionRequest } from "../permission/index.js";
import { formatPermissionPrompt } from "./render.js";

// Lệnh mở rộng cho REPL (vd /clear, /cost...), do CLI đăng ký.
export interface ReplCommand {
  name: string;
  description: string;
  run(args: string): Promise<void> | void;
}

export interface ReplOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  runTurn: (input: string, signal: AbortSignal) => Promise<TurnResult>;
  terminal?: boolean;
  commands?: ReplCommand[];
}

/**
 * REPL terminal: nhận input, chạy turn qua callback, xử lý lệnh /help /exit,
 * prompt permission y/N và Ctrl+C.
 */
export class Repl {
  private readonly rl: Interface;
  private readonly output: NodeJS.WritableStream;
  private readonly runTurn: (input: string, signal: AbortSignal) => Promise<TurnResult>;
  private readonly commands: ReplCommand[];
  private busy = false;
  private closed = false;
  private idleInterrupts = 0;
  private currentController?: AbortController;
  private pendingPermission?: (decision: ApprovalDecision) => void;
  private closeResolve?: () => void;

  /** Khởi tạo readline interface và nối các sự kiện line/SIGINT/close. */
  constructor(options: ReplOptions) {
    this.output = options.output;
    this.runTurn = options.runTurn;
    this.commands = options.commands ?? [];
    this.rl = createInterface({
      input: options.input,
      output: options.output,
      terminal: options.terminal ?? false,
      crlfDelay: Infinity,
    });
    // Mỗi dòng input đi qua handleLine; Ctrl+C đi qua handleInterrupt.
    this.rl.on("line", (line) => {
      void this.handleLine(line);
    });
    this.rl.on("SIGINT", () => {
      this.handleInterrupt();
    });
    // Khi đóng readline: deny permission đang chờ và giải phóng promise start().
    this.rl.on("close", () => {
      this.closed = true;
      if (this.pendingPermission) {
        const resolve = this.pendingPermission;
        this.pendingPermission = undefined;
        resolve("deny");
      }
      this.closeResolve?.();
    });
  }

  /** Cho biết một turn đang chạy hay không. */
  get isBusy(): boolean {
    return this.busy;
  }

  /** Bắt đầu vòng readline; promise resolve khi REPL đóng. */
  start(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.closeResolve = resolve;
      this.prompt();
    });
  }

  /** Đóng REPL: abort turn hiện tại, resolve permission đang chờ và close readline. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.currentController?.abort();
    this.rl.close();
  }

  /** Ghi text ra output. */
  private write(text: string): void {
    this.output.write(text);
  }

  /** In prompt `> ` nếu REPL chưa đóng. */
  private prompt(): void {
    if (!this.closed) {
      this.write("> ");
    }
  }

  /**
   * Xử lý một dòng input theo thứ tự ưu tiên:
   * 1. Đang chờ trả lời permission → dòng này là y/n.
   * 2. Đang chạy turn → thông báo chờ (chen chỉ dẫn là P2).
   * 3. Rảnh → lệnh `/...`, hoặc bắt đầu turn mới.
   */
  private async handleLine(rawLine: string): Promise<void> {
    const line = rawLine.trim();

    // Chỉ nhận y/yes là allow; mọi câu trả lời khác đều deny để an toàn.
    if (this.pendingPermission) {
      const resolve = this.pendingPermission;
      this.pendingPermission = undefined;
      const answer = line.toLowerCase();
      resolve(answer === "y" || answer === "yes" ? "allow" : "deny");
      return;
    }

    if (this.busy) {
      this.write("\n[turn running: wait for completion or press Ctrl+C]\n");
      return;
    }

    this.idleInterrupts = 0;

    if (line.length === 0) {
      this.prompt();
      return;
    }

    if (line.startsWith("/")) {
      await this.handleCommand(line);
      return;
    }

    await this.executeTurn(line);
  }

  /** Dựng text help từ lệnh builtin và các lệnh mở rộng. */
  private helpText(): string {
    const lines = ["Commands:"];
    lines.push("  /help   Show this help");
    lines.push("  /exit   Exit the agent");
    for (const command of this.commands) {
      lines.push(`  /${command.name.padEnd(9)}${command.description}`);
    }
    lines.push("  Ctrl+C  Cancel the current turn; press twice when idle to exit");
    return lines.join("\n");
  }

  /** Xử lý các lệnh bắt đầu bằng `/`: builtin và lệnh mở rộng do CLI cung cấp. */
  private async handleCommand(line: string): Promise<void> {
    const trimmed = line.trim();
    const rawCommand = trimmed.split(/\s+/)[0]?.toLowerCase() ?? "";
    const args = trimmed.slice(rawCommand.length).trim();
    switch (rawCommand) {
      case "/help":
        this.write(`${this.helpText()}\n`);
        this.prompt();
        return;
      case "/exit":
      case "/quit":
        this.close();
        return;
      default:
        break;
    }
    const name = rawCommand.startsWith("/") ? rawCommand.slice(1) : rawCommand;
    const command = this.commands.find((entry) => entry.name === name);
    if (!command) {
      this.write(`Unknown command: ${rawCommand}. Type /help for commands.\n`);
      this.prompt();
      return;
    }
    try {
      await command.run(args);
    } catch (error) {
      this.write(`\n[error] ${error instanceof Error ? error.message : String(error)}\n`);
    }
    this.prompt();
  }

  /**
   * Chạy một turn với AbortController riêng; luôn giải phóng trạng thái busy
   * và in prompt lại sau khi turn kết thúc hoặc lỗi.
   */
  private async executeTurn(input: string): Promise<void> {
    this.busy = true;
    const controller = new AbortController();
    this.currentController = controller;
    try {
      await this.runTurn(input, controller.signal);
    } catch (error) {
      this.write(`\n[error] ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      this.busy = false;
      this.currentController = undefined;
      if (this.pendingPermission) {
        const resolve = this.pendingPermission;
        this.pendingPermission = undefined;
        resolve("deny");
      }
      this.prompt();
    }
  }

  /** Hiển thị prompt duyệt và chờ người dùng trả lời y/N (trả về Promise). */
  requestPermission(request: PermissionRequest): Promise<ApprovalDecision> {
    if (this.closed) {
      return Promise.resolve("deny");
    }
    // Lưu resolver để handleLine định tuyến câu trả lời kế tiếp vào đây.
    this.write(formatPermissionPrompt(request.summary, request.preview));
    return new Promise<ApprovalDecision>((resolve) => {
      this.pendingPermission = resolve;
    });
  }

  /**
   * Xử lý Ctrl+C: đang chạy turn thì abort (và deny permission đang chờ);
   * đang rảnh thì lần đầu in gợi ý, lần thứ hai thoát.
   */
  handleInterrupt(): void {
    if (this.closed) {
      return;
    }
    if (this.busy) {
      this.write("\n^C cancelling current turn...\n");
      if (this.pendingPermission) {
        const resolve = this.pendingPermission;
        this.pendingPermission = undefined;
        resolve("deny");
      }
      this.currentController?.abort();
      this.idleInterrupts = 0;
      return;
    }

    if (this.idleInterrupts >= 1) {
      this.write("\nBye.\n");
      this.close();
      return;
    }
    this.idleInterrupts = 1;
    this.write("\nPress Ctrl+C again to exit.\n");
  }
}

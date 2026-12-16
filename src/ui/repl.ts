import { createInterface, type Interface } from "node:readline";
import type { TurnResult } from "../agent/loop.js";
import type { ApprovalDecision, PermissionRequest } from "../permission/index.js";
import { formatPermissionPrompt } from "./render.js";

export interface ReplOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  runTurn: (input: string, signal: AbortSignal) => Promise<TurnResult>;
  terminal?: boolean;
}

const HELP_TEXT = [
  "Commands:",
  "  /help   Show this help",
  "  /exit   Exit the agent",
  "  Ctrl+C  Cancel the current turn; press twice when idle to exit",
].join("\n");

export class Repl {
  private readonly rl: Interface;
  private readonly output: NodeJS.WritableStream;
  private readonly runTurn: (input: string, signal: AbortSignal) => Promise<TurnResult>;
  private busy = false;
  private closed = false;
  private idleInterrupts = 0;
  private currentController?: AbortController;
  private pendingPermission?: (decision: ApprovalDecision) => void;
  private closeResolve?: () => void;

  constructor(options: ReplOptions) {
    this.output = options.output;
    this.runTurn = options.runTurn;
    this.rl = createInterface({
      input: options.input,
      output: options.output,
      terminal: options.terminal ?? false,
      crlfDelay: Infinity,
    });
    this.rl.on("line", (line) => {
      void this.handleLine(line);
    });
    this.rl.on("SIGINT", () => {
      this.handleInterrupt();
    });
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

  get isBusy(): boolean {
    return this.busy;
  }

  start(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.closeResolve = resolve;
      this.prompt();
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.currentController?.abort();
    this.rl.close();
  }

  private write(text: string): void {
    this.output.write(text);
  }

  private prompt(): void {
    if (!this.closed) {
      this.write("> ");
    }
  }

  private async handleLine(rawLine: string): Promise<void> {
    const line = rawLine.trim();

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
      this.handleCommand(line);
      return;
    }

    await this.executeTurn(line);
  }

  private handleCommand(line: string): void {
    const command = line.split(/\s+/)[0]?.toLowerCase() ?? "";
    switch (command) {
      case "/help":
        this.write(`${HELP_TEXT}\n`);
        this.prompt();
        break;
      case "/exit":
      case "/quit":
        this.close();
        break;
      default:
        this.write(`Unknown command: ${command}. Type /help for commands.\n`);
        this.prompt();
        break;
    }
  }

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

  requestPermission(request: PermissionRequest): Promise<ApprovalDecision> {
    if (this.closed) {
      return Promise.resolve("deny");
    }
    this.write(formatPermissionPrompt(request.summary, request.preview));
    return new Promise<ApprovalDecision>((resolve) => {
      this.pendingPermission = resolve;
    });
  }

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

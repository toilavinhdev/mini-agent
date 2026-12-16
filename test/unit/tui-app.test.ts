import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { TurnResult } from "../../src/agent/index.js";
import { TuiApp, type TuiHeaderState } from "../../src/ui/tui/index.js";
import type { TuiKey } from "../../src/ui/tui/keys.js";

/** Input stream giả lập TTY có setRawMode để test vòng đời raw mode. */
class FakeInput extends PassThrough {
  isTTY = true;
  setRawMode = vi.fn();
}

/** Output stream giả lập TTY thu thập toàn bộ khung đã vẽ. */
class FakeOutput extends PassThrough {
  isTTY = true;
  columns = 80;
  rows = 24;
  text = "";
  constructor() {
    super();
    this.on("data", (chunk: Buffer) => {
      this.text += chunk.toString("utf8");
    });
  }
}

const header: TuiHeaderState = {
  model: "test-model",
  workspace: "/repo",
  git: { branch: "master", dirty: false },
  planMode: false,
  costUsd: 0,
  contextTokens: 10,
  maxContextTokens: 1000,
};

/** Tạo TurnResult mẫu cho các test TuiApp. */
function makeTurnResult(overrides: Partial<TurnResult> = {}): TurnResult {
  return {
    reason: "end",
    steps: 1,
    finalText: "ok",
    usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    sessionUsage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    ...overrides,
  };
}

/** Gõ từng ký tự vào app qua handleKey. */
function typeText(app: TuiApp, text: string): void {
  for (const char of Array.from(text)) {
    app.handleKey(char, {});
  }
}

/** Chờ một điều kiện bất đồng bộ với timeout ngắn. */
async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("TuiApp", () => {
  it("starts, accepts UTF-8 input, submits turn and exits", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const turns: string[] = [];
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => header,
      runTurn: async (text) => {
        turns.push(text);
        return makeTurnResult();
      },
    });
    const started = app.start();
    expect(output.text).toContain("\x1b[?1049h");
    expect(app.getScreenLines()[0]).toContain("model=test-model");

    typeText(app, "xin chào");
    expect(app.getScreenLines()[23]).toContain("> xin chào");
    app.handleKey(undefined, { name: "return" } as TuiKey);
    await waitUntil(() => turns.length === 1);
    expect(turns[0]).toBe("xin chào");
    await waitUntil(() => !app.isBusy);

    typeText(app, "/exit");
    app.handleKey(undefined, { name: "return" } as TuiKey);
    await started;
    expect(output.text).toContain("\x1b[?1049l");
  });

  it("handles permission panel keys allow, deny and Ctrl+C", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => header,
      runTurn: async () => makeTurnResult(),
    });
    const started = app.start();
    const request = {
      tool: "write_file",
      actionClass: "write" as const,
      decision: "ask" as const,
      arguments: { path: "a.txt" },
      summary: "Write a.txt",
      preview: "-old\n+new",
    };

    const first = app.requestPermission(request);
    expect(app.getScreenLines().join("\n")).toContain("Permission required: Write a.txt");
    expect(app.getScreenLines().join("\n")).toContain("+new");
    app.handleKey("y", {});
    await expect(first).resolves.toBe("allow");

    const second = app.requestPermission(request);
    app.handleKey("n", {});
    await expect(second).resolves.toBe("deny");

    const third = app.requestPermission(request);
    app.handleKey(undefined, { name: "escape" });
    await expect(third).resolves.toBe("deny");

    const fourth = app.requestPermission(request);
    app.handleKey("\x03", { name: "c", ctrl: true });
    await expect(fourth).resolves.toBe("deny");

    typeText(app, "/exit");
    app.handleKey(undefined, { name: "return" });
    await started;
  });

  it("renders streaming text, tool events, cost header and compaction", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    let currentHeader = { ...header };
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => currentHeader,
      runTurn: async () => makeTurnResult(),
    });
    app.handleEvent({ type: "turn_start", userInput: "hi" });
    app.handleEvent({ type: "model_start", step: 1, request: {} as never });
    app.handleEvent({ type: "text_delta", text: "Hello " });
    app.handleEvent({ type: "text_delta", text: "world\nline2" });
    app.handleEvent({
      type: "model_end",
      step: 1,
      streamed: true,
      response: {
        text: "Hello world\nline2",
        toolCalls: [],
        stopReason: "end",
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    });
    app.handleEvent({
      type: "tool_call",
      call: { id: "c1", name: "echo", arguments: { text: "hi" } },
    });
    app.handleEvent({
      type: "tool_result",
      call: { id: "c1", name: "echo", arguments: { text: "hi" } },
      result: { toolCallId: "c1", status: "ok", content: "hi" },
    });
    app.handleEvent({
      type: "context_compacted",
      tokensBefore: 200,
      tokensAfter: 100,
      droppedToolResults: 2,
      summarized: true,
    });
    currentHeader = { ...currentHeader, costUsd: 0.002, contextTokens: 50 };
    app.handleEvent({
      type: "turn_end",
      reason: "end",
      steps: 2,
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
      sessionUsage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    });

    const text = app.getScreenLines().join("\n");
    expect(text).toContain("Hello world");
    expect(text).toContain("line2");
    expect(text).toContain("-> echo");
    expect(text).toContain("<- echo [ok]");
    expect(text).toContain("[context] compacted");
    expect(text).toContain("[done] reason=end");
    expect(text).toContain("cost=$0.0020");
  });

  it("renders streamed assistant text through markdown on model_end", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => header,
      runTurn: async () => makeTurnResult(),
    });
    const markdown = ["# Result", "", "**bold** and `code`", "- item one"].join("\n");
    app.handleEvent({ type: "turn_start", userInput: "hi" });
    app.handleEvent({ type: "model_start", step: 1, request: {} as never });
    app.handleEvent({ type: "text_delta", text: markdown.slice(0, 10) });
    app.handleEvent({ type: "text_delta", text: markdown.slice(10) });
    app.handleEvent({
      type: "model_end",
      step: 1,
      streamed: true,
      response: {
        text: markdown,
        toolCalls: [],
        stopReason: "end",
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    });
    const screenText = app.getScreenLines().join("\n");
    expect(screenText).toContain("Result");
    expect(screenText).toContain("bold and code");
    expect(screenText).toContain("• item one");
    expect(screenText).not.toContain("**bold**");
    expect(screenText).not.toContain("`code`");
  });

  it("scrolls viewport with PgUp/PgDn/Home/End", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 12,
      color: false,
      getHeader: () => header,
      runTurn: async () => makeTurnResult(),
    });
    app.appendLines(Array.from({ length: 40 }, (_, index) => `line-${index}`));
    expect(app.getScreenLines().join("\n")).toContain("line-39");

    app.handleKey(undefined, { name: "pageup" });
    expect(app.getScreenLines().join("\n")).not.toContain("line-39");
    expect(app.getScreenLines()[10]).toContain("scroll ↑");

    app.handleKey(undefined, { name: "home" });
    expect(app.getScreenLines().join("\n")).toContain("line-0");
    app.handleKey(undefined, { name: "end" });
    expect(app.getScreenLines().join("\n")).toContain("line-39");
  });

  it("aborts the running turn on Ctrl+C and exits on second idle Ctrl+C", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    let aborted = false;
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => header,
      runTurn: async (_text, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve();
          });
        });
        return makeTurnResult({ reason: "aborted" });
      },
    });
    const started = app.start();
    typeText(app, "long work");
    app.handleKey(undefined, { name: "return" });
    await waitUntil(() => app.isBusy);
    app.handleKey("\x03", { name: "c", ctrl: true });
    expect(aborted).toBe(true);
    await waitUntil(() => !app.isBusy);

    app.handleKey("\x03", { name: "c", ctrl: true });
    expect(app.getScreenLines().join("\n")).toContain("Press Ctrl+C again");
    app.handleKey("\x03", { name: "c", ctrl: true });
    await started;
    expect(output.text).toContain("\x1b[?1049l");
  });

  it("renders help text with dynamic commands and keeps raw mode lifecycle", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 24,
      color: false,
      getHeader: () => header,
      commands: [{ name: "cost", description: "Show cost", run: () => undefined }],
      runTurn: async () => makeTurnResult(),
    });
    const started = app.start();
    expect(input.setRawMode).toHaveBeenCalledWith(true);
    typeText(app, "/help");
    app.handleKey(undefined, { name: "return" });
    const text = app.getScreenLines().join("\n");
    expect(text).toContain("/cost");
    expect(text).toContain("Show cost");
    expect(text).toContain("PgUp/PgDn");
    typeText(app, "/exit");
    app.handleKey(undefined, { name: "return" });
    await started;
    expect(input.setRawMode).toHaveBeenCalledWith(false);
  });

  it("shows slash-command suggestions, navigates with arrows and completes with Tab", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const costRun = vi.fn();
    const clearRun = vi.fn();
    const app = new TuiApp({
      input,
      output,
      width: 80,
      height: 16,
      color: false,
      getHeader: () => header,
      commands: [
        { name: "cost", description: "Show cost", run: costRun },
        { name: "clear", description: "Clear context", run: clearRun },
      ],
      runTurn: async () => makeTurnResult(),
    });
    const started = app.start();

    typeText(app, "/");
    let text = app.getScreenLines().join("\n");
    expect(text).toContain("> /help");
    expect(text).toContain("/cost");
    expect(text).toContain("/clear");

    app.handleKey(undefined, { name: "down" });
    text = app.getScreenLines().join("\n");
    expect(text).toContain("> /exit");

    app.handleKey(undefined, { name: "down" });
    text = app.getScreenLines().join("\n");
    expect(text).toContain("> /cost");

    app.handleKey(undefined, { name: "tab" });
    expect(app.getScreenLines()[15]).toContain("> /cost");
    // Xóa phần đã complete để test lọc theo prefix.
    for (let index = 0; index < 6; index += 1) {
      app.handleKey(undefined, { name: "backspace" });
    }

    // Lọc theo prefix và Enter chạy lệnh đang chọn.
    typeText(app, "/cl");
    await waitUntil(() => app.getScreenLines().join("\n").includes("> /clear"));
    app.handleKey(undefined, { name: "return" });
    await waitUntil(() => clearRun.mock.calls.length === 1);
    expect(costRun).not.toHaveBeenCalled();

    // Esc ẩn gợi ý.
    typeText(app, "/");
    expect(app.getScreenLines().join("\n")).toContain("/help");
    app.handleKey(undefined, { name: "escape" });
    expect(app.getScreenLines().join("\n")).not.toContain("> /help");
    app.handleKey(undefined, { name: "backspace" });

    typeText(app, "/exit");
    app.handleKey(undefined, { name: "return" });
    await started;
  });

  it("adapts when output dimensions change", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const app = new TuiApp({
      input,
      output,
      color: false,
      getHeader: () => header,
      runTurn: async () => makeTurnResult(),
    });
    expect(app.getScreenLines()).toHaveLength(24);
    output.columns = 60;
    output.rows = 12;
    expect(app.getScreenLines()).toHaveLength(12);
    expect(app.getScreenLines()[0]).toContain("model=test-model");
  });
});

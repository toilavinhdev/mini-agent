import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { FakeModelClient, type ModelResponse } from "../../src/model/index.js";
import { startCli } from "../../src/ui/cli.js";
import type { TuiKey } from "../../src/ui/tui/keys.js";
import { makeTempDir } from "../helpers.js";

/** Input stream giả lập TTY cho test CLI TUI. */
class FakeTtyInput extends PassThrough {
  isTTY = true;
  setRawMode = vi.fn();
}

/** Output stream giả lập TTY, ghi lại toàn bộ chuỗi đã xuất. */
class FakeTtyOutput extends PassThrough {
  isTTY = true;
  columns = 80;
  rows = 24;
  text = "";
  /** Khởi tạo và gom dữ liệu ghi ra vào `text`. */
  constructor() {
    super();
    this.on("data", (chunk: Buffer) => {
      this.text += chunk.toString("utf8");
    });
  }
}

/** Tạo output stream thường (không TTY) để test fallback REPL. */
function collectPlainOutput() {
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  return {
    output,
    get text() {
      return text;
    },
  };
}

/** Poll điều kiện cho tới khi đúng hoặc timeout. */
async function waitUntil(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Gửi chuỗi ký tự qua sự kiện keypress của TUI. */
function typeKeys(input: FakeTtyInput, text: string): void {
  for (const char of text) {
    input.emit("keypress", char, {} satisfies TuiKey);
  }
}

/** Gửi phím Enter. */
function pressEnter(input: FakeTtyInput): void {
  input.emit("keypress", "\r", { name: "return" } satisfies TuiKey);
}

/** Gửi một chuỗi rồi Enter. */
function submit(input: FakeTtyInput, text: string): void {
  typeKeys(input, text);
  pressEnter(input);
}

/** Chờ frame idle xuất hiện sau frame [done] cuối cùng (turn đã lưu session xong). */
async function waitForIdle(output: FakeTtyOutput): Promise<void> {
  await waitUntil(() => {
    const doneIndex = output.text.lastIndexOf("[done]");
    return doneIndex >= 0 && output.text.lastIndexOf("idle") > doneIndex;
  });
  // Chờ thêm một nhịp để saveCurrentSession trong CLI hoàn tất và TuiApp rảnh lại.
  await new Promise((resolve) => setTimeout(resolve, 80));
}

function textResponse(text: string): ModelResponse {
  return {
    text,
    toolCalls: [],
    stopReason: "end",
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

function toolResponse(calls: ModelResponse["toolCalls"]): ModelResponse {
  return {
    text: "",
    toolCalls: calls,
    stopReason: "tool_use",
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

describe("TUI CLI integration", () => {
  it("runs TUI flow with approval panel, streaming text and clean exit", async () => {
    const workspace = makeTempDir("mini-agent-tui-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const input = new FakeTtyInput();
    const output = new FakeTtyOutput();
    const fake = new FakeModelClient(
      [
        toolResponse([
          {
            id: "c1",
            name: "edit_file",
            arguments: {
              path: "src/calc.js",
              oldText: "return a - b;",
              newText: "return a + b;",
            },
          },
        ]),
        textResponse("Fixed via TUI"),
      ],
      { streaming: true, chunkSize: 4 },
    );
    const promise = startCli({
      cwd: workspace,
      homeDir: makeTempDir("mini-agent-home-"),
      env: {},
      input,
      output,
      color: false,
      tui: true,
      logFilePath: null,
      sessionDir: join(makeTempDir("mini-agent-sessions-"), "sessions"),
      createModel: () => fake,
    });

    await waitUntil(() => output.text.includes("mini-agent | model="));
    expect(output.text).toContain("\x1b[?1049h");

    submit(input, "fix the failing test");
    await waitUntil(() => output.text.includes("Permission required: Edit src/calc.js"));
    expect(output.text).toContain("return a + b;");
    input.emit("keypress", "y", {} satisfies TuiKey);

    await waitUntil(() => output.text.includes("Fixed via TUI"));
    await waitForIdle(output);
    await waitUntil(() =>
      readFileSync(join(workspace, "src", "calc.js"), "utf8").includes("return a + b;"),
    );
    expect(output.text).toContain("-> edit_file");
    expect(output.text).toContain("[done] reason=end");

    submit(input, "/exit");
    await promise;
    expect(output.text).toContain("\x1b[?1049l");
    expect(input.setRawMode).toHaveBeenCalledWith(true);
    expect(input.setRawMode).toHaveBeenCalledWith(false);
  });

  it("shows plan mode in header and denies mutations", async () => {
    const workspace = makeTempDir("mini-agent-tui-plan-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const before = readFileSync(join(workspace, "src", "calc.js"), "utf8");
    const input = new FakeTtyInput();
    const output = new FakeTtyOutput();
    const fake = new FakeModelClient([
      toolResponse([
        {
          id: "c1",
          name: "edit_file",
          arguments: {
            path: "src/calc.js",
            oldText: "return a - b;",
            newText: "return a + b;",
          },
        },
      ]),
      textResponse("Plan mode blocked it"),
    ]);
    const promise = startCli({
      cwd: workspace,
      homeDir: makeTempDir("mini-agent-home-"),
      env: {},
      input,
      output,
      color: false,
      tui: true,
      planMode: true,
      logFilePath: null,
      sessionDir: join(makeTempDir("mini-agent-sessions-"), "sessions"),
      createModel: () => fake,
    });

    await waitUntil(() => output.text.includes("plan=ON"));
    submit(input, "fix the test");
    await waitUntil(() => output.text.includes("Plan mode blocked it"));
    await waitForIdle(output);
    expect(output.text).toContain("[denied]");
    expect(output.text).not.toContain("Permission required:");
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toBe(before);

    submit(input, "/exit");
    await promise;
  });

  it("falls back to REPL when --tui is used without a TTY", async () => {
    const workspace = makeTempDir("mini-agent-tui-fallback-");
    const input = new PassThrough();
    const collected = collectPlainOutput();
    const promise = startCli({
      cwd: workspace,
      homeDir: makeTempDir("mini-agent-home-"),
      env: {},
      input,
      output: collected.output,
      color: false,
      tui: true,
      logFilePath: null,
      sessionDir: join(makeTempDir("mini-agent-sessions-"), "sessions"),
      createModel: () => new FakeModelClient([]),
    });

    await waitUntil(() => collected.text.includes("TUI requires a TTY; falling back to REPL."));
    await waitUntil(() => collected.text.includes("mini-agent — model="));
    expect(collected.text).not.toContain("\x1b[?1049h");
    input.write("/exit\n");
    await promise;
  });
});

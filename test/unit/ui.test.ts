import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { TurnResult } from "../../src/agent/index.js";
import { formatPermissionPrompt, renderEvent } from "../../src/ui/render.js";
import { Repl } from "../../src/ui/repl.js";

/** Tạo output stream thu thập text đã ghi để assert. */
function collectOutput() {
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

/** Poll điều kiện cho tới khi đúng hoặc timeout (dùng cho test bất đồng bộ). */
async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Tạo TurnResult mẫu với usage/cost cố định. */
function turnResult(overrides: Partial<TurnResult> = {}): TurnResult {
  return {
    reason: "end",
    steps: 1,
    finalText: "ok",
    usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    sessionUsage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    ...overrides,
  };
}

describe("renderEvent", () => {
  it("renders model text, tool calls, tool results and cost summary", () => {
    const collector = collectOutput();
    renderEvent({ type: "turn_start", userInput: "hi" }, collector.output);
    renderEvent({ type: "model_start", step: 1 }, collector.output);
    renderEvent(
      {
        type: "model_end",
        step: 1,
        response: {
          text: "checking",
          toolCalls: [{ id: "c1", name: "echo", arguments: { text: "hi" } }],
          stopReason: "tool_use",
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      },
      collector.output,
    );
    renderEvent(
      { type: "tool_call", call: { id: "c1", name: "echo", arguments: { text: "hi" } } },
      collector.output,
    );
    renderEvent(
      {
        type: "tool_result",
        call: { id: "c1", name: "echo", arguments: { text: "hi" } },
        result: { toolCallId: "c1", status: "ok", content: "hi", truncated: true },
      },
      collector.output,
    );
    renderEvent(
      {
        type: "turn_end",
        reason: "end",
        steps: 2,
        usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
        sessionUsage: { inputTokens: 20, outputTokens: 10, costUsd: 0.002 },
      },
      collector.output,
    );

    expect(collector.text).toContain("[model] step 1");
    expect(collector.text).toContain("assistant> checking");
    expect(collector.text).toContain("-> echo");
    expect(collector.text).toContain("[ok]");
    expect(collector.text).toContain("(output truncated)");
    expect(collector.text).toContain("reason=end");
    expect(collector.text).toContain("steps=2");
    expect(collector.text).toContain("tokens=10/5");
    expect(collector.text).toContain("cost=$0.001000");
    expect(collector.text).toContain("session=$0.002000");

    renderEvent(
      {
        type: "tool_result",
        call: { id: "c2", name: "fail", arguments: {} },
        result: { toolCallId: "c2", status: "error", content: "boom" },
      },
      collector.output,
    );
    expect(collector.text).toContain("[error]");
  });

  it("formats a permission prompt with preview", () => {
    const prompt = formatPermissionPrompt("Write app.txt (10 bytes)", "+hello\n-world");
    expect(prompt).toContain("Permission required: Write app.txt");
    expect(prompt).toContain("Preview:");
    expect(prompt).toContain("+hello");
    expect(prompt).toContain("Allow? [y/N] ");
  });
});

describe("Repl", () => {
  it("handles /help, runs a turn and exits on /exit", async () => {
    const input = new PassThrough();
    const collector = collectOutput();
    const turns: string[] = [];
    const repl = new Repl({
      input,
      output: collector.output,
      runTurn: async (text) => {
        turns.push(text);
        return turnResult();
      },
    });
    const started = repl.start();

    input.write("/help\n");
    await waitUntil(() => collector.text.includes("Commands:"));
    expect(collector.text).toContain("/exit");

    input.write("hello agent\n");
    await waitUntil(() => turns.length === 1);
    await waitUntil(() => collector.text.endsWith("> "));

    input.write("/unknown\n");
    await waitUntil(() => collector.text.includes("Unknown command: /unknown"));
    await waitUntil(() => collector.text.endsWith("> "));
    input.write("/exit\n");
    await started;
    expect(turns).toEqual(["hello agent"]);
  });

  it("answers permission requests with y/n", async () => {
    const input = new PassThrough();
    const collector = collectOutput();
    const decisions: string[] = [];
    const holder: { current?: Repl } = {};
    let pendingRequest = 0;
    const repl = new Repl({
      input,
      output: collector.output,
      async runTurn() {
        if (!holder.current) {
          throw new Error("Repl not initialized");
        }
        pendingRequest += 1;
        const decision = await holder.current.requestPermission({
          tool: "write_file",
          actionClass: "write",
          decision: "ask",
          arguments: { path: "app.txt" },
          summary: "Write app.txt",
          preview: "+hello",
        });
        decisions.push(decision);
        return turnResult();
      },
    });
    holder.current = repl;
    const started = repl.start();

    input.write("first\n");
    await waitUntil(() => collector.text.includes("Allow? [y/N] "));
    input.write("y\n");
    await waitUntil(() => decisions.length === 1);
    expect(decisions[0]).toBe("allow");

    await waitUntil(() => collector.text.endsWith("> "));
    input.write("second\n");
    await waitUntil(() => pendingRequest === 2 && collector.text.includes("Allow? [y/N] "));
    input.write("n\n");
    await waitUntil(() => decisions.length === 2);
    expect(decisions[1]).toBe("deny");

    await waitUntil(() => collector.text.endsWith("> "));
    input.write("/exit\n");
    await started;
  });

  it("cancels the current turn on Ctrl+C and exits on second idle Ctrl+C", async () => {
    const input = new PassThrough();
    const collector = collectOutput();
    let aborted = false;
    let releaseTurn: (() => void) | undefined;
    const repl = new Repl({
      input,
      output: collector.output,
      runTurn: async (_text, signal) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        await new Promise<void>((resolve) => {
          releaseTurn = resolve;
          signal.addEventListener("abort", resolve);
        });
        return turnResult({ reason: "aborted" });
      },
    });
    const started = repl.start();

    input.write("long work\n");
    await waitUntil(() => repl.isBusy);
    repl.handleInterrupt();
    expect(aborted).toBe(true);
    releaseTurn?.();
    await waitUntil(() => !repl.isBusy);
    await waitUntil(() => collector.text.endsWith("> "));

    repl.handleInterrupt();
    expect(collector.text).toContain("Press Ctrl+C again to exit.");
    repl.handleInterrupt();
    await started;
    expect(collector.text).toContain("Bye.");
  });

  it("resolves pending permission as deny when interrupted", async () => {
    const input = new PassThrough();
    const collector = collectOutput();
    let decision = "";
    const holder: { current?: Repl } = {};
    const repl = new Repl({
      input,
      output: collector.output,
      async runTurn(_text, signal) {
        const result = await holder.current?.requestPermission({
          tool: "bash",
          actionClass: "exec",
          decision: "ask",
          arguments: { command: "rm -rf /" },
          summary: "Run command: rm -rf /",
        });
        decision = result ?? "";
        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          signal.addEventListener("abort", () => resolve());
        });
        return turnResult({ reason: "aborted" });
      },
    });
    holder.current = repl;
    const started = repl.start();

    input.write("danger\n");
    await waitUntil(() => collector.text.includes("Allow? [y/N] "));
    repl.handleInterrupt();
    await waitUntil(() => decision !== "");
    expect(decision).toBe("deny");
    await waitUntil(() => !repl.isBusy);
    input.write("/exit\n");
    await started;
  });
});

import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { FakeModelClient, type ModelResponse } from "../../src/model/index.js";
import { startCli } from "../../src/ui/cli.js";
import { makeTempDir } from "../helpers.js";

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

/** Chờ output chứa `needle` đủ `count` lần (phân biệt các prompt liên tiếp). */
function waitForCount(text: () => string, needle: string, count: number): Promise<void> {
  return waitUntil(() => text().split(needle).length - 1 >= count);
}

/** Tạo response kết thúc turn cho model giả. */
function textResponse(text: string): ModelResponse {
  return {
    text,
    toolCalls: [],
    stopReason: "end",
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

/** Tạo response gọi tool cho model giả. */
function toolResponse(calls: ModelResponse["toolCalls"]): ModelResponse {
  return {
    text: "",
    toolCalls: calls,
    stopReason: "tool_use",
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

/** Khởi động CLI với input/output PassThrough, model giả và workspace tạm. */
function setupCli(
  script: ConstructorParameters<typeof FakeModelClient>[0],
  workspaceRoot: string,
  options: { planMode?: boolean; logFilePath?: string | null; sessionDir?: string } = {},
) {
  const input = new PassThrough();
  const collected = collectOutput();
  const fake = new FakeModelClient(script);
  const home = makeTempDir("mini-agent-home-");
  const promise = startCli({
    cwd: workspaceRoot,
    homeDir: home,
    env: {},
    input,
    output: collected.output,
    color: false,
    logFilePath: options.logFilePath ?? null,
    ...(options.planMode !== undefined ? { planMode: options.planMode } : {}),
    ...(options.sessionDir ? { sessionDir: options.sessionDir } : {}),
    createModel: () => fake,
  });
  return { input, output: collected, fake, promise };
}

/** Gửi một lệnh REPL và chờ output chứa chuỗi mong đợi rồi chờ prompt trở lại. */
async function sendCommand(
  cli: ReturnType<typeof setupCli>,
  command: string,
  expected: string,
): Promise<void> {
  cli.input.write(`${command}\n`);
  await waitUntil(() => cli.output.text.includes(expected));
  await waitUntil(() => cli.output.text.endsWith("> "));
}

describe("CLI integration", () => {
  it("runs the demo flow: read, edit with approval, run tests, report", async () => {
    const workspace = makeTempDir("mini-agent-demo-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const cli = setupCli(
      [
        toolResponse([{ id: "c1", name: "read_file", arguments: { path: "src/calc.js" } }]),
        toolResponse([
          {
            id: "c2",
            name: "edit_file",
            arguments: {
              path: "src/calc.js",
              oldText: "return a - b;",
              newText: "return a + b;",
            },
          },
        ]),
        toolResponse([{ id: "c3", name: "bash", arguments: { command: "node --test" } }]),
        textResponse("Fixed add() and verified with node --test."),
      ],
      workspace,
    );

    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("fix the failing test\n");
    await waitForCount(() => cli.output.text, "Allow? [y/N] ", 1);
    expect(cli.output.text).toContain("Permission required: Edit src/calc.js");
    expect(cli.output.text).toContain("return a + b;");
    cli.input.write("y\n");

    await waitForCount(() => cli.output.text, "Allow? [y/N] ", 2);
    expect(cli.output.text).toContain("Permission required: Run command: node --test");
    cli.input.write("y\n");

    await waitUntil(() => cli.output.text.includes("Fixed add() and verified"));
    await waitUntil(() => cli.output.text.endsWith("> "));
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toContain("return a + b;");
    expect(cli.output.text).toContain("exit code: 0");
    expect(cli.output.text).toContain("reason=end");
    expect(cli.output.text).toContain("cost=$");
    expect(cli.output.text).toContain("session=$");
    expect(cli.fake.requests).toHaveLength(4);
    const toolNames = cli.fake.requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "read_file",
        "list_dir",
        "find_files",
        "grep",
        "write_file",
        "edit_file",
        "bash",
      ]),
    );

    cli.input.write("/exit\n");
    await cli.promise;
  });

  it("denies a write when the user rejects the permission prompt", async () => {
    const workspace = makeTempDir("mini-agent-demo-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const before = readFileSync(join(workspace, "src", "calc.js"), "utf8");
    const cli = setupCli(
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
        textResponse("Could not apply the change."),
      ],
      workspace,
    );

    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("fix it\n");
    await waitForCount(() => cli.output.text, "Allow? [y/N] ", 1);
    cli.input.write("n\n");
    await waitUntil(() => cli.output.text.includes("Could not apply"));
    await waitUntil(() => cli.output.text.endsWith("> "));
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toBe(before);
    expect(cli.output.text).toContain("[denied]");
    expect(cli.output.text).toContain("denied by user");

    cli.input.write("/exit\n");
    await cli.promise;
  });

  it("shows help and exits cleanly", async () => {
    const workspace = makeTempDir("mini-agent-empty-");
    const cli = setupCli([], workspace);
    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("/help\n");
    await waitUntil(() => cli.output.text.includes("Commands:"));
    expect(cli.output.text).toContain("/exit");
    cli.input.write("/exit\n");
    await cli.promise;
    expect(cli.output.text).toContain("Commands:");
  });

  it("supports V1 commands: add, todos, cost, model, plan, summarize, sessions", async () => {
    const workspace = makeTempDir("mini-agent-cmd-");
    writeFileSync(join(workspace, "note.txt"), "hello note\n", "utf8");
    const cli = setupCli([textResponse("answer one")], workspace, {
      sessionDir: join(makeTempDir("mini-agent-sessions-"), "sessions"),
    });
    await waitUntil(() => cli.output.text.endsWith("> "));

    await sendCommand(cli, "/add note.txt", "Added note.txt");
    await sendCommand(cli, "/todos", "(no todos)");
    await sendCommand(cli, "/cost", "Tokens:");
    await sendCommand(cli, "/model custom-model", "Model set to custom-model");
    await sendCommand(cli, "/plan on", "Plan mode: ON");
    await sendCommand(cli, "/plan off", "Plan mode: OFF");

    cli.input.write("hello agent\n");
    await waitUntil(() => cli.output.text.includes("answer one"));
    await waitUntil(() => cli.output.text.endsWith("> "));
    expect(cli.fake.requests[0]?.model).toBe("custom-model");
    const firstMessage = cli.fake.requests[0]?.messages[0];
    expect(firstMessage?.role === "user" ? firstMessage.content : "").toContain("File note.txt:");

    await sendCommand(cli, "/summarize", "Context:");
    await sendCommand(cli, "/save", "Saved session");
    const savedMatch = cli.output.text.match(/Saved session (\S+)/);
    expect(savedMatch?.[1]).toBeTruthy();
    const savedId = savedMatch?.[1] ?? "";
    await sendCommand(cli, "/sessions", `- ${savedId}`);
    await sendCommand(cli, "/branch", "Branched to session");
    await sendCommand(cli, `/open ${savedId}`, "Opened session");
    await sendCommand(cli, "/clear", "Context cleared.");
    await sendCommand(cli, "/help", "/rollback");

    cli.input.write("/exit\n");
    await cli.promise;
  });

  it("blocks writes and exec in plan mode until turned off", async () => {
    const workspace = makeTempDir("mini-agent-plan-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const before = readFileSync(join(workspace, "src", "calc.js"), "utf8");
    const cli = setupCli(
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
        textResponse("Plan mode blocked the edit."),
      ],
      workspace,
    );
    await waitUntil(() => cli.output.text.endsWith("> "));
    await sendCommand(cli, "/plan on", "Plan mode: ON");
    cli.input.write("fix calc\n");
    await waitUntil(() => cli.output.text.includes("Plan mode blocked"));
    await waitUntil(() => cli.output.text.endsWith("> "));
    expect(cli.output.text).toContain("[denied]");
    expect(cli.output.text).toContain("denied by permission policy");
    expect(cli.output.text).not.toContain("Allow? [y/N]");
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toBe(before);
    cli.input.write("/exit\n");
    await cli.promise;
  });

  it("rolls back files changed in the last turn via /rollback", async () => {
    const workspace = makeTempDir("mini-agent-rollback-");
    cpSync(join(process.cwd(), "examples", "demo-project"), workspace, { recursive: true });
    const cli = setupCli(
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
        textResponse("Fixed the bug."),
      ],
      workspace,
    );
    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("fix calc\n");
    await waitForCount(() => cli.output.text, "Allow? [y/N] ", 1);
    cli.input.write("y\n");
    await waitUntil(() => cli.output.text.includes("Fixed the bug."));
    await waitUntil(() => cli.output.text.endsWith("> "));
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toContain("return a + b;");

    await sendCommand(cli, "/rollback", "Rolled back 1 file(s)");
    expect(readFileSync(join(workspace, "src", "calc.js"), "utf8")).toContain("return a - b;");
    cli.input.write("/exit\n");
    await cli.promise;
  });

  it("writes redacted JSONL logs for model and tool events", async () => {
    const workspace = makeTempDir("mini-agent-logs-");
    const logPath = join(makeTempDir("mini-agent-logdir-"), "logs", "agent.jsonl");
    const cli = setupCli([textResponse("logged answer")], workspace, { logFilePath: logPath });
    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("my key sk-secret1234567890abcdef\n");
    await waitUntil(() => cli.output.text.includes("logged answer"));
    await waitUntil(() => cli.output.text.endsWith("> "));
    cli.input.write("/exit\n");
    await cli.promise;

    const raw = readFileSync(logPath, "utf8");
    expect(raw).not.toContain("sk-secret1234567890abcdef");
    expect(raw).toContain("[REDACTED]");
    const lines = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { message?: string; meta?: Record<string, unknown> });
    expect(lines.some((line) => line.message === "startup")).toBe(true);
    expect(
      lines.some((line) => {
        const event = line.meta?.event as { type?: string } | undefined;
        return line.message === "agent_event" && event?.type === "model_start";
      }),
    ).toBe(true);
  });
});

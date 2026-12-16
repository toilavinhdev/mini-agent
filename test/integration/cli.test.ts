import { cpSync, readFileSync } from "node:fs";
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
function setupCli(script: ConstructorParameters<typeof FakeModelClient>[0], workspaceRoot: string) {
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
    createModel: () => fake,
  });
  return { input, output: collected, fake, promise };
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
});

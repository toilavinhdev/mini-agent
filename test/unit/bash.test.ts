import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ToolExecutor, ToolRegistry, createBashTool } from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir } from "../helpers.js";

/** Dựng workspace tạm + bash tool; mặc định tự động duyệt exec. */
function setup(options?: Parameters<typeof createBashTool>[0]) {
  const root = makeTempDir();
  const registry = new ToolRegistry();
  registry.register(createBashTool(options));
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: root,
    maxOutputBytes: 64 * 1024,
    permissionEngine: makePermissionEngine(root),
    requestApproval: () => "allow",
  });
  return {
    root,
    run: (command: string, timeoutMs?: number, signal?: AbortSignal) =>
      executor.run(
        {
          id: "b1",
          name: "bash",
          arguments: { command, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
        },
        signal,
      ),
  };
}

describe("bash tool", () => {
  it("runs a command in the workspace and captures stdout", async () => {
    const { root, run } = setup();
    writeFileSync(join(root, "hello.txt"), "content-from-file", "utf8");
    const result = await run("pwd && cat hello.txt");
    expect(result.status).toBe("ok");
    expect(result.meta?.exitCode).toBe(0);
    expect(result.meta?.timedOut).toBe(false);
    expect(result.content).toContain("exit code: 0");
    expect(result.content).toContain(realpathSync(root));
    expect(result.content).toContain("content-from-file");
  });

  it("returns exit code and stderr for failing commands as a normal result", async () => {
    const { run } = setup();
    const result = await run("printf 'oops' >&2; exit 3");
    expect(result.status).toBe("ok");
    expect(result.meta?.exitCode).toBe(3);
    expect(result.content).toContain("exit code: 3");
    expect(result.content).toContain("oops");
  });

  it("kills a command that exceeds the timeout", async () => {
    const { run } = setup();
    const started = Date.now();
    const result = await run("sleep 5", 100);
    const elapsed = Date.now() - started;
    expect(result.status).toBe("ok");
    expect(result.meta?.timedOut).toBe(true);
    expect(result.meta?.timeoutMs).toBe(100);
    expect(result.content).toContain("timed out after 100ms");
    expect(elapsed).toBeLessThan(3000);
  });

  it("caps timeoutMs at maxTimeoutMs", async () => {
    const { run } = setup({ defaultTimeoutMs: 50, maxTimeoutMs: 100 });
    const started = Date.now();
    const result = await run("sleep 5", 9999);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.meta?.timeoutMs).toBe(100);
    expect(result.meta?.timedOut).toBe(true);
  });

  it("cancels a running command when aborted", async () => {
    const { run } = setup();
    const controller = new AbortController();
    const pending = run("sleep 5", 10_000, controller.signal);
    setTimeout(() => controller.abort(), 50);
    const result = await pending;
    expect(result.status).toBe("cancelled");
  });
});

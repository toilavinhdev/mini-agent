import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PermissionSettings } from "../../src/config/index.js";
import {
  ToolExecutor,
  ToolRegistry,
  echoTool,
  type ToolDef,
  type ToolResult,
} from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir } from "../helpers.js";

const allowAllSettings: PermissionSettings = {
  defaults: { read: "allow", write: "allow", exec: "allow", network: "allow" },
  rules: [],
};

/** Dựng registry + executor với các tool mẫu (echo/fail/big) cho test. */
function setup(options?: { maxOutputBytes?: number; settings?: PermissionSettings }) {
  const registry = new ToolRegistry();
  registry.register(echoTool);
  const failing: ToolDef = {
    name: "fail",
    description: "Always throws",
    actionClass: "read",
    inputSchema: z.object({}).strict(),
    execute() {
      throw new Error("boom");
    },
  };
  const big: ToolDef = {
    name: "big",
    description: "Returns a large string",
    actionClass: "read",
    inputSchema: z.object({ size: z.number().int().positive() }).strict(),
    execute(input) {
      const size = (input as { size: number }).size;
      return { content: "x".repeat(size), meta: { size } };
    },
  };
  registry.register(failing);
  registry.register(big);
  const root = makeTempDir();
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: root,
    maxOutputBytes: options?.maxOutputBytes ?? 1024,
    permissionEngine: makePermissionEngine(root, options?.settings ?? allowAllSettings),
  });
  return { registry, executor };
}

describe("ToolRegistry", () => {
  it("exposes tool specs with JSON schema and rejects duplicates", () => {
    const { registry } = setup();
    const specs = registry.specs();
    const echo = specs.find((spec) => spec.name === "echo");
    expect(echo).toBeDefined();
    expect(echo?.actionClass).toBe("read");
    expect(echo?.description).toBe(echoTool.description);
    expect(echo?.inputSchema).toMatchObject({ type: "object" });
    expect(registry.names()).toEqual(["echo", "fail", "big"]);
    expect(() => registry.register(echoTool)).toThrowError(/already registered/);
  });
});

describe("ToolExecutor", () => {
  it("executes a valid tool call and returns an ok envelope", async () => {
    const { executor } = setup();
    const result = await executor.run({ id: "c1", name: "echo", arguments: { text: "hello" } });
    expect(result).toEqual({ toolCallId: "c1", status: "ok", content: "hello" });
  });

  it("returns an error result for unknown tools", async () => {
    const { executor } = setup();
    const result = await executor.run({ id: "c1", name: "missing", arguments: {} });
    expect(result.status).toBe("error");
    expect(result.content).toMatch(/Unknown tool: missing/);
  });

  it("returns validation errors with field path", async () => {
    const { executor } = setup();
    const result = await executor.run({ id: "c1", name: "echo", arguments: { text: 42 } });
    expect(result.status).toBe("error");
    expect(result.content).toMatch(/Invalid input for echo/);
    expect(result.content).toMatch(/text/);
  });

  it("catches tool exceptions and returns an error result", async () => {
    const { executor } = setup();
    const result = await executor.run({ id: "c1", name: "fail", arguments: {} });
    expect(result).toEqual({
      toolCallId: "c1",
      status: "error",
      content: "Tool fail failed: boom",
    });
  });

  it("truncates oversized output and flags it", async () => {
    const { executor } = setup({ maxOutputBytes: 20 });
    const result = await executor.run({ id: "c1", name: "big", arguments: { size: 100 } });
    expect(result.status).toBe("ok");
    expect(result.truncated).toBe(true);
    expect(result.content).toContain("[output truncated: 100 bytes > 20 bytes]");
    expect(result.meta).toEqual({ size: 100 });
  });

  it("preserves meta without setting truncated for short output", async () => {
    const { executor } = setup();
    const result = await executor.run({ id: "c1", name: "big", arguments: { size: 5 } });
    expect(result.status).toBe("ok");
    expect(result.truncated).toBeUndefined();
    expect(result.meta).toEqual({ size: 5 });
  });

  it("returns a denied result when the permission engine denies", async () => {
    const deniedSettings: PermissionSettings = {
      defaults: { read: "deny", write: "deny", exec: "deny", network: "deny" },
      rules: [],
    };
    const { executor } = setup({ settings: deniedSettings });
    const result = await executor.run({ id: "c1", name: "echo", arguments: { text: "hi" } });
    expect(result.status).toBe("denied");
  });

  it("returns a cancelled result when already aborted", async () => {
    const { executor } = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await executor.run(
      { id: "c1", name: "echo", arguments: { text: "hi" } },
      controller.signal,
    );
    expect(result.status).toBe("cancelled");
  });

  it("always returns exactly one result per call", async () => {
    const { executor } = setup();
    const calls = [
      { id: "c1", name: "echo", arguments: { text: "a" } },
      { id: "c2", name: "fail", arguments: {} },
      { id: "c3", name: "missing", arguments: {} },
    ];
    const results: ToolResult[] = [];
    for (const call of calls) {
      results.push(await executor.run(call));
    }
    expect(results.map((result) => result.toolCallId)).toEqual(["c1", "c2", "c3"]);
  });
});

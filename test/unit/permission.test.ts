import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PermissionSettings } from "../../src/config/index.js";
import {
  PermissionEngine,
  type ApprovalHandler,
  type PermissionRequest,
} from "../../src/permission/index.js";
import {
  ToolExecutor,
  ToolRegistry,
  createFileTools,
  type ToolDef,
  type ToolResult,
} from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir, makeTestConfig } from "../helpers.js";

const mockInputSchema = z
  .object({
    path: z.string().optional(),
    command: z.string().optional(),
    content: z.string().optional(),
  })
  .strict();

/** Tạo tool giả với actionClass cho trước để test rule permission. */
function mockTool(name: string, actionClass: ToolDef["actionClass"]): ToolDef {
  return {
    name,
    description: `Mock ${name}`,
    actionClass,
    inputSchema: mockInputSchema,
    execute() {
      return { content: "executed" };
    },
  };
}

const readTool = mockTool("read_file", "read");
const writeTool = mockTool("write_file", "write");
const bashTool = mockTool("bash", "exec");
const webTool = mockTool("web_fetch", "network");

const defaultSettings: PermissionSettings = makeTestConfig().permissions;

describe("PermissionEngine", () => {
  it("uses the configured defaults for each action class", () => {
    const engine = new PermissionEngine(defaultSettings);
    expect(engine.evaluate({ id: "1", name: "read_file", arguments: {} }, readTool)).toBe("allow");
    expect(engine.evaluate({ id: "1", name: "write_file", arguments: {} }, writeTool)).toBe("ask");
    expect(engine.evaluate({ id: "1", name: "bash", arguments: {} }, bashTool)).toBe("ask");
    expect(engine.evaluate({ id: "1", name: "web_fetch", arguments: {} }, webTool)).toBe("deny");
  });

  it("prefers more specific rules over general action class rules", () => {
    const settings: PermissionSettings = {
      defaults: defaultSettings.defaults,
      rules: [
        { match: { actionClass: "write" }, decision: "deny" },
        { match: { path: "src/**" }, decision: "allow" },
      ],
    };
    const engine = new PermissionEngine(settings);
    expect(
      engine.evaluate({ id: "1", name: "write_file", arguments: { path: "src/a.ts" } }, writeTool),
    ).toBe("allow");
    expect(
      engine.evaluate(
        { id: "1", name: "write_file", arguments: { path: "other/a.ts" } },
        writeTool,
      ),
    ).toBe("deny");
  });

  it("applies deny > ask > allow when rule specificity ties", () => {
    const settings: PermissionSettings = {
      defaults: defaultSettings.defaults,
      rules: [
        { match: { path: "src/**" }, decision: "allow" },
        { match: { path: "src/secret/**" }, decision: "deny" },
        { match: { path: "src/tmp/**" }, decision: "ask" },
      ],
    };
    const engine = new PermissionEngine(settings);
    expect(
      engine.evaluate(
        { id: "1", name: "write_file", arguments: { path: "src/secret/key.ts" } },
        writeTool,
      ),
    ).toBe("deny");
    expect(
      engine.evaluate(
        { id: "1", name: "write_file", arguments: { path: "src/tmp/a.ts" } },
        writeTool,
      ),
    ).toBe("ask");
    expect(
      engine.evaluate({ id: "1", name: "write_file", arguments: { path: "src/a.ts" } }, writeTool),
    ).toBe("allow");
  });

  it("matches tool names and command prefixes", () => {
    const settings: PermissionSettings = {
      defaults: defaultSettings.defaults,
      rules: [
        { match: { tool: "bash", commandPrefix: "npm test" }, decision: "allow" },
        { match: { tool: "bash", commandPrefix: "rm" }, decision: "deny" },
        { match: { tool: "read_file" }, decision: "ask" },
      ],
    };
    const engine = new PermissionEngine(settings);
    expect(
      engine.evaluate(
        { id: "1", name: "bash", arguments: { command: "npm test -- --watch=false" } },
        bashTool,
      ),
    ).toBe("allow");
    expect(
      engine.evaluate({ id: "1", name: "bash", arguments: { command: "rm -rf tmp" } }, bashTool),
    ).toBe("deny");
    expect(engine.evaluate({ id: "1", name: "bash", arguments: { command: "ls" } }, bashTool)).toBe(
      "ask",
    );
    expect(engine.evaluate({ id: "1", name: "read_file", arguments: {} }, readTool)).toBe("ask");
  });
});

/** Dựng executor với tool file thật và ghi lại các permission request. */
function setupExecutor(options?: {
  requestApproval?: ApprovalHandler;
  settings?: PermissionSettings;
}) {
  const root = makeTempDir();
  const registry = new ToolRegistry();
  for (const tool of createFileTools()) {
    registry.register(tool);
  }
  const requests: PermissionRequest[] = [];
  let handler = options?.requestApproval ?? (() => "allow" as const);
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: root,
    maxOutputBytes: 64 * 1024,
    permissionEngine: makePermissionEngine(root, options?.settings),
    requestApproval: async (request) => {
      requests.push(request);
      return await handler(request);
    },
  });
  const setHandler = (next: ApprovalHandler) => {
    handler = next;
  };
  const run = (id: string, name: string, args: unknown): Promise<ToolResult> =>
    executor.run({ id, name, arguments: args });
  return { root, run, requests, setHandler };
}

describe("ToolExecutor permission integration", () => {
  it("denies ask decisions when no approval handler is available and does not execute", async () => {
    const root = makeTempDir();
    const registry = new ToolRegistry();
    let executions = 0;
    const countingWriteTool: ToolDef = {
      name: "counting_write",
      description: "Counts executions",
      actionClass: "write",
      inputSchema: z.object({}).strict(),
      execute() {
        executions += 1;
        return { content: "done" };
      },
    };
    registry.register(countingWriteTool);
    const executor = new ToolExecutor({
      registry,
      workspaceRoot: root,
      maxOutputBytes: 1024,
      permissionEngine: makePermissionEngine(root),
    });

    const result = await executor.run({ id: "c1", name: "counting_write", arguments: {} });

    expect(result.status).toBe("denied");
    expect(result.content).toMatch(/requires approval/);
    expect(executions).toBe(0);
  });

  it("executes after approval and denies when the user rejects", async () => {
    const root = makeTempDir();
    const registry = new ToolRegistry();
    let executions = 0;
    registry.register({
      name: "counting_write",
      description: "Counts executions",
      actionClass: "write",
      inputSchema: z.object({}).strict(),
      execute() {
        executions += 1;
        return { content: "done" };
      },
    } satisfies ToolDef);
    let answer: "allow" | "deny" = "allow";
    const requests: PermissionRequest[] = [];
    const executor = new ToolExecutor({
      registry,
      workspaceRoot: root,
      maxOutputBytes: 1024,
      permissionEngine: makePermissionEngine(root),
      requestApproval(request) {
        requests.push(request);
        return answer;
      },
    });

    const allowed = await executor.run({ id: "c1", name: "counting_write", arguments: {} });
    expect(allowed.status).toBe("ok");
    expect(executions).toBe(1);
    expect(requests[0]).toMatchObject({
      tool: "counting_write",
      actionClass: "write",
      decision: "ask",
    });
    expect(requests[0]?.summary).toContain("counting_write");

    answer = "deny";
    const denied = await executor.run({ id: "c2", name: "counting_write", arguments: {} });
    expect(denied.status).toBe("denied");
    expect(denied.content).toMatch(/denied by user/);
    expect(executions).toBe(1);
  });

  it("includes a diff preview for write_file and edit_file before approval", async () => {
    const { root, run, requests, setHandler } = setupExecutor({
      requestApproval: () => "deny",
    });
    writeFileSync(join(root, "app.txt"), "old line\n", "utf8");

    await run("w1", "write_file", { path: "app.txt", content: "new line\n" });
    expect(requests[0]?.tool).toBe("write_file");
    expect(requests[0]?.summary).toContain("Write app.txt");
    expect(requests[0]?.preview).toContain("--- a/app.txt");
    expect(requests[0]?.preview).toContain("+++ b/app.txt");
    expect(requests[0]?.preview).toContain("-old line");
    expect(requests[0]?.preview).toContain("+new line");

    setHandler(() => "allow");
    await run("e1", "edit_file", {
      path: "app.txt",
      oldText: "old line",
      newText: "edited line",
    });
    expect(requests[1]?.tool).toBe("edit_file");
    expect(requests[1]?.summary).toContain("Edit app.txt");
    expect(requests[1]?.preview).toContain("-old line");
    expect(requests[1]?.preview).toContain("+edited line");
    expect(readFileSync(join(root, "app.txt"), "utf8")).toContain("edited line");
  });

  it("does not write when approval is denied", async () => {
    const { root, run } = setupExecutor({ requestApproval: () => "deny" });
    const result = await run("w1", "write_file", { path: "blocked.txt", content: "nope" });
    expect(result.status).toBe("denied");
    expect(() => readFileSync(join(root, "blocked.txt"), "utf8")).toThrow();
  });

  it("redacts secrets in the approval request preview and arguments", async () => {
    const { run, requests } = setupExecutor({ requestApproval: () => "deny" });
    const secret = "sk-secret1234567890abcdef";
    await run("w1", "write_file", {
      path: "config.ts",
      content: `export const key = "${secret}";\n`,
    });
    const request = requests[0];
    expect(request?.preview).not.toContain(secret);
    expect(request?.preview).toContain("[REDACTED]");
    expect(JSON.stringify(request?.arguments)).not.toContain(secret);
    expect(JSON.stringify(request?.arguments)).toContain("[REDACTED]");
  });
});

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TodoStore, createTodoTool } from "../../src/agent/todo.js";
import type { PermissionSettings } from "../../src/config/index.js";
import { noopLogger } from "../../src/logging/index.js";
import { PermissionEngine } from "../../src/permission/index.js";
import type { ToolDef } from "../../src/tools/index.js";
import { makeTempDir } from "../helpers.js";

const defaults: PermissionSettings["defaults"] = {
  read: "allow",
  write: "ask",
  exec: "ask",
  network: "deny",
};

/** Tạo tool giả với actionClass cho trước để test plan mode. */
function mockTool(name: string, actionClass: ToolDef["actionClass"]): ToolDef {
  return {
    name,
    description: name,
    actionClass,
    inputSchema: z.object({}).strict(),
    execute: () => ({ content: "ok" }),
  };
}

describe("todo list", () => {
  it("updates and renders todo items with statuses", async () => {
    const store = new TodoStore();
    expect(store.render()).toBe("(no todos)");
    const tool = createTodoTool(store);
    const result = await tool.execute(
      {
        todos: [
          { content: "inspect bug", status: "completed" },
          { content: "fix parser", status: "in_progress" },
          { content: "run tests", status: "pending" },
        ],
      },
      { workspaceRoot: makeTempDir(), logger: noopLogger },
    );
    expect(result.content).toBe("- [x] inspect bug\n- [~] fix parser\n- [ ] run tests");
    expect(store.list()).toHaveLength(3);
    expect(tool.describe?.({ todos: [] })).toContain("0 items");
  });
});

describe("plan mode", () => {
  it("blocks write/exec/network and allows read until plan mode is turned off", () => {
    const engine = new PermissionEngine({ defaults, rules: [] }, { readOnly: true });
    const read = mockTool("read_file", "read");
    const write = mockTool("write_file", "write");
    const exec = mockTool("bash", "exec");
    const network = mockTool("web_fetch", "network");

    expect(engine.evaluate({ id: "1", name: "read_file", arguments: {} }, read)).toBe("allow");
    expect(engine.evaluate({ id: "1", name: "write_file", arguments: {} }, write)).toBe("deny");
    expect(engine.evaluate({ id: "1", name: "bash", arguments: {} }, exec)).toBe("deny");
    expect(engine.evaluate({ id: "1", name: "web_fetch", arguments: {} }, network)).toBe("deny");
    expect(engine.isReadOnly).toBe(true);

    engine.setReadOnly(false);
    expect(engine.isReadOnly).toBe(false);
    expect(engine.evaluate({ id: "1", name: "write_file", arguments: {} }, write)).toBe("ask");
    expect(engine.evaluate({ id: "1", name: "bash", arguments: {} }, exec)).toBe("ask");
  });
});

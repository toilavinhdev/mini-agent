import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ToolExecutor,
  ToolRegistry,
  createBashTool,
  createFileTools,
} from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir } from "../helpers.js";

describe("tool integration", () => {
  it("edits a file with edit_file and verifies the change with bash", async () => {
    const root = makeTempDir();
    const registry = new ToolRegistry();
    for (const tool of [...createFileTools(), createBashTool()]) {
      registry.register(tool);
    }
    const executor = new ToolExecutor({
      registry,
      workspaceRoot: root,
      maxOutputBytes: 64 * 1024,
      permissionEngine: makePermissionEngine(root),
      requestApproval: () => "allow",
    });

    const write = await executor.run({
      id: "c1",
      name: "write_file",
      arguments: {
        path: "index.js",
        content: "const value = 1;\nconsole.log(`value=${value}`);\n",
      },
    });
    expect(write.status).toBe("ok");

    const edit = await executor.run({
      id: "c2",
      name: "edit_file",
      arguments: {
        path: "index.js",
        oldText: "const value = 1;",
        newText: "const value = 2;",
      },
    });
    expect(edit.status).toBe("ok");
    expect(readFileSync(join(root, "index.js"), "utf8")).toContain("const value = 2;");

    const run = await executor.run({
      id: "c3",
      name: "bash",
      arguments: { command: "node index.js" },
    });
    expect(run.status).toBe("ok");
    expect(run.meta?.exitCode).toBe(0);
    expect(run.content).toContain("stdout:\nvalue=2");
  });
});

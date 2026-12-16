import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ToolExecutor,
  ToolRegistry,
  createBashTool,
  createFileTools,
} from "../../src/tools/index.js";
import { CheckpointManager } from "../../src/workspace/checkpoint.js";
import { makePermissionEngine, makeTempDir } from "../helpers.js";

function setup() {
  const root = makeTempDir();
  const checkpoint = new CheckpointManager();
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
    checkpoint,
  });
  const run = (id: string, name: string, args: unknown) =>
    executor.run({ id, name, arguments: args });
  return { root, checkpoint, executor, run };
}

describe("CheckpointManager", () => {
  it("restores modified files and removes newly created files on rollback", async () => {
    const { root, checkpoint, run } = setup();
    const existing = join(root, "existing.txt");
    const untouched = join(root, "untouched.txt");
    writeFileSync(existing, "original\n", "utf8");
    writeFileSync(untouched, "keep\n", "utf8");

    checkpoint.beginTurn();
    await run("w1", "write_file", { path: "existing.txt", content: "changed\n" });
    await run("w2", "edit_file", {
      path: "existing.txt",
      oldText: "changed",
      newText: "changed again",
    });
    await run("w3", "write_file", { path: "new-file.txt", content: "new\n" });
    expect(readFileSync(existing, "utf8")).toBe("changed again\n");

    checkpoint.beginTurn();
    expect(checkpoint.hasRollback()).toBe(true);
    const result = checkpoint.rollbackLast();

    expect(result.restored).toHaveLength(2);
    expect(readFileSync(existing, "utf8")).toBe("original\n");
    expect(readFileSync(untouched, "utf8")).toBe("keep\n");
    expect(() => readFileSync(join(root, "new-file.txt"), "utf8")).toThrow();
  });

  it("does not rollback shell side effects", async () => {
    const { root, checkpoint, run } = setup();
    writeFileSync(join(root, "seed.txt"), "seed\n", "utf8");

    checkpoint.beginTurn();
    await run("w1", "write_file", { path: "seed.txt", content: "modified\n" });
    await run("b1", "bash", { command: "printf 'shell' > shell-created.txt" });
    checkpoint.beginTurn();

    checkpoint.rollbackLast();
    expect(readFileSync(join(root, "seed.txt"), "utf8")).toBe("seed\n");
    expect(readFileSync(join(root, "shell-created.txt"), "utf8")).toBe("shell");
  });
});

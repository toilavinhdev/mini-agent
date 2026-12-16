import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ToolExecutor,
  ToolRegistry,
  createFileTools,
  type ToolResult,
} from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir } from "../helpers.js";

/** Dựng workspace tạm + đủ tool file; mặc định tự động duyệt thao tác ghi. */
function setup(options?: {
  maxOutputBytes?: number;
  limits?: Parameters<typeof createFileTools>[0];
}) {
  const root = makeTempDir();
  const registry = new ToolRegistry();
  for (const tool of createFileTools(options?.limits)) {
    registry.register(tool);
  }
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: root,
    maxOutputBytes: options?.maxOutputBytes ?? 64 * 1024,
    permissionEngine: makePermissionEngine(root),
    requestApproval: () => "allow",
  });
  const run = (id: string, name: string, args: unknown): Promise<ToolResult> =>
    executor.run({ id, name, arguments: args });
  return { root, executor, run };
}

describe("file tools", () => {
  it("writes, reads whole files and reads line slices", async () => {
    const { run, root } = setup();
    const writeResult = await run("w1", "write_file", {
      path: "nested/notes.txt",
      content: "line1\nline2\nline3\nline4",
    });
    expect(writeResult.status).toBe("ok");
    expect(writeResult.content).toContain("Wrote");
    expect(readFileSync(join(root, "nested", "notes.txt"), "utf8")).toBe(
      "line1\nline2\nline3\nline4",
    );

    const all = await run("r1", "read_file", { path: "nested/notes.txt" });
    expect(all.status).toBe("ok");
    expect(all.content).toBe("line1\nline2\nline3\nline4");

    const slice = await run("r2", "read_file", {
      path: "nested/notes.txt",
      offset: 2,
      limit: 2,
    });
    expect(slice.status).toBe("ok");
    expect(slice.content).toBe("line2\nline3");
  });

  it("returns clear errors for missing files and directories", async () => {
    const { run } = setup();
    const missing = await run("r1", "read_file", { path: "missing.txt" });
    expect(missing.status).toBe("error");
    expect(missing.content).toMatch(/File not found: missing\.txt/);

    await run("w1", "write_file", { path: "dir.txt", content: "x" });
    const notFile = await run("r2", "read_file", { path: "." });
    expect(notFile.status).toBe("error");
    expect(notFile.content).toMatch(/Is a directory/);
  });

  it("rejects writes outside the workspace root", async () => {
    const { run } = setup();
    const result = await run("w1", "write_file", {
      path: "../escape.txt",
      content: "nope",
    });
    expect(result.status).toBe("error");
    expect(result.content).toMatch(/escapes workspace root/);
  });

  it("edits a unique match and rejects zero or multiple matches", async () => {
    const { run, root } = setup();
    await run("w1", "write_file", {
      path: "edit.txt",
      content: "alpha beta alpha",
    });

    const zero = await run("e1", "edit_file", {
      path: "edit.txt",
      oldText: "gamma",
      newText: "delta",
    });
    expect(zero.status).toBe("error");
    expect(zero.content).toMatch(/not found/);

    const multiple = await run("e2", "edit_file", {
      path: "edit.txt",
      oldText: "alpha",
      newText: "delta",
    });
    expect(multiple.status).toBe("error");
    expect(multiple.content).toMatch(/not unique.*2 occurrences/);
    expect(readFileSync(join(root, "edit.txt"), "utf8")).toBe("alpha beta alpha");

    const ok = await run("e3", "edit_file", {
      path: "edit.txt",
      oldText: "beta",
      newText: "BETA",
    });
    expect(ok.status).toBe("ok");
    expect(readFileSync(join(root, "edit.txt"), "utf8")).toBe("alpha BETA alpha");
  });

  it("lists, finds and greps files while honoring ignore rules and limits", async () => {
    const { run, root } = setup({
      limits: { maxListEntries: 3, maxFindResults: 1, maxGrepMatches: 1 },
    });
    mkdirSync(join(root, "src", "nested"), { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "const needle = 1;\n", "utf8");
    writeFileSync(join(root, "src", "nested", "b.ts"), "// needle two\nconst x = 2;\n", "utf8");
    writeFileSync(join(root, "src", "c.md"), "needle in markdown\n", "utf8");
    writeFileSync(join(root, "top1.txt"), "a\n", "utf8");
    writeFileSync(join(root, "top2.txt"), "b\n", "utf8");
    writeFileSync(join(root, "top3.txt"), "c\n", "utf8");
    writeFileSync(join(root, "node_modules", "dep.ts"), "needle ignored\n", "utf8");

    const list = await run("l1", "list_dir", { path: ".", depth: 1 });
    expect(list.status).toBe("ok");
    expect(list.content).toContain("src/");
    expect(list.content).not.toContain("node_modules");
    expect(list.content).toContain("[listing truncated at 3 entries]");

    const deeper = await run("l2", "list_dir", { path: "src", depth: 2 });
    expect(deeper.status).toBe("ok");
    expect(deeper.content).toContain("nested/");

    const find = await run("f1", "find_files", { pattern: "**/*.ts" });
    expect(find.status).toBe("ok");
    expect(find.content).toContain("src/a.ts");
    expect(find.content).not.toContain("node_modules");
    expect(find.content).toContain("[results truncated at 1 files]");

    const grep = await run("g1", "grep", { pattern: "needle" });
    expect(grep.status).toBe("ok");
    expect(grep.content).toContain("src/a.ts:1:const needle = 1;");
    expect(grep.content).not.toContain("node_modules");
    expect(grep.content).toContain("[results truncated at 1 matches]");

    const grepGlob = await run("g2", "grep", { pattern: "needle", glob: "*.md" });
    expect(grepGlob.status).toBe("ok");
    expect(grepGlob.content).toContain("src/c.md:1:needle in markdown");

    const badRegex = await run("g3", "grep", { pattern: "(" });
    expect(badRegex.status).toBe("error");
    expect(badRegex.content).toMatch(/Invalid regular expression/);
  });

  it("rejects paths outside the workspace for every file tool", async () => {
    const { run, root } = setup();
    writeFileSync(join(root, "..", "outside.txt"), "keep", "utf8");
    const calls: Array<[string, unknown]> = [
      ["read_file", { path: "../outside.txt" }],
      ["list_dir", { path: "../" }],
      ["find_files", { pattern: "*", path: "../" }],
      ["grep", { pattern: "keep", path: "../outside.txt" }],
      ["write_file", { path: "../outside.txt", content: "hacked" }],
      ["edit_file", { path: "../outside.txt", oldText: "keep", newText: "hacked" }],
    ];
    for (const [name, args] of calls) {
      const result = await run(`p-${name}`, name, args);
      expect(result.status).toBe("error");
      expect(result.content).toMatch(/escapes workspace root/);
    }
    expect(readFileSync(join(root, "..", "outside.txt"), "utf8")).toBe("keep");
  });

  it("reports truncation through the executor for oversized tool output", async () => {
    const { run } = setup({ maxOutputBytes: 40 });
    await run("w1", "write_file", { path: "big.txt", content: "x".repeat(200) });
    const result = await run("r1", "read_file", { path: "big.txt" });
    expect(result.status).toBe("ok");
    expect(result.truncated).toBe(true);
    expect(result.content).toContain("[output truncated:");
  });
});

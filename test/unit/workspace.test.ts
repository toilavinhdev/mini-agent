import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Workspace, WorkspaceError, matchesGlob } from "../../src/workspace/index.js";
import { makeTempDir } from "../helpers.js";

/** Tạo cây thư mục mẫu gồm file thường, thư mục ignore và `.gitignore`. */
function makeWorkspace() {
  const parent = makeTempDir();
  const root = join(parent, "repo");
  mkdirSync(join(root, "src", "nested"), { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });
  mkdirSync(join(root, "dist"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");
  writeFileSync(join(root, "src", "nested", "b.ts"), "export const b = 2;\n", "utf8");
  writeFileSync(join(root, "node_modules", "dep.js"), "ignored\n", "utf8");
  writeFileSync(join(root, "dist", "out.js"), "ignored\n", "utf8");
  writeFileSync(join(root, "docs", "ignored.md"), "ignored\n", "utf8");
  writeFileSync(join(root, "ignore.tmp"), "ignored\n", "utf8");
  writeFileSync(join(root, ".gitignore"), "*.tmp\ndocs/*.md\n", "utf8");
  return { parent, root };
}

describe("glob matching", () => {
  it("matches basename patterns and full path patterns", () => {
    expect(matchesGlob("src/a.ts", "*.ts")).toBe(true);
    expect(matchesGlob("src/a.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("a.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("src/nested/b.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("docs/readme.md", "src/**/*.ts")).toBe(false);
  });
});

describe("Workspace", () => {
  it("resolves paths inside the root", () => {
    const { root } = makeWorkspace();
    const workspace = new Workspace({ root });
    expect(workspace.root).toBe(root);
    expect(workspace.resolvePath(".")).toBe(root);
    expect(workspace.resolvePath("src/a.ts")).toBe(join(root, "src", "a.ts"));
    expect(workspace.resolvePath("new/dir/file.txt")).toBe(join(root, "new", "dir", "file.txt"));
  });

  it("rejects lexical escapes with .. and absolute paths", () => {
    const { parent, root } = makeWorkspace();
    const workspace = new Workspace({ root });
    expect(() => workspace.resolvePath("../outside.txt")).toThrowError(WorkspaceError);
    expect(() => workspace.resolvePath(join(parent, "outside.txt"))).toThrowError(WorkspaceError);
    expect(() => workspace.resolvePath("/etc/passwd")).toThrowError(WorkspaceError);
  });

  it("rejects symlinks that escape the root", () => {
    const { parent, root } = makeWorkspace();
    const outside = join(parent, "secret.txt");
    writeFileSync(outside, "secret\n", "utf8");
    symlinkSync(outside, join(root, "escape-link"));
    const workspace = new Workspace({ root });
    expect(() => workspace.resolvePath("escape-link")).toThrowError(WorkspaceError);
  });

  it("ignores default directories and .gitignore patterns", () => {
    const { root } = makeWorkspace();
    const workspace = new Workspace({ root });
    expect(workspace.isIgnored("node_modules/dep.js")).toBe(true);
    expect(workspace.isIgnored("dist/out.js")).toBe(true);
    expect(workspace.isIgnored(".git/config")).toBe(true);
    expect(workspace.isIgnored("ignore.tmp")).toBe(true);
    expect(workspace.isIgnored("docs/ignored.md")).toBe(true);
    expect(workspace.isIgnored("src/a.ts")).toBe(false);
    expect(workspace.isIgnored("src/nested/b.ts")).toBe(false);
  });
});

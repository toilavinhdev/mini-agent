import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const srcRoot = join(repoRoot, "src");

function listTsFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      result.push(...listTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      result.push(full);
    }
  }
  return result;
}

function resolveImport(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) {
    return undefined;
  }
  const raw = resolve(dirname(fromFile), specifier.replace(/\.js$/, ".ts"));
  if (raw.endsWith(".ts")) {
    return raw;
  }
  return join(raw, "index.ts");
}

function moduleOf(file: string): string {
  const rel = relative(srcRoot, file);
  const parts = rel.split(/[\\/]/);
  return parts.length > 1 ? (parts[0] ?? rel) : "root";
}

function importEdges(): { files: string[]; graph: Map<string, string[]> } {
  const files = listTsFiles(srcRoot);
  const graph = new Map<string, string[]>();
  const importRe = /(?:import|export)[^"']*?from\s*["']([^"']+)["']/g;

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const edges: string[] = [];
    for (const match of content.matchAll(importRe)) {
      const specifier = match[1];
      if (!specifier) {
        continue;
      }
      const target = resolveImport(file, specifier);
      if (target) {
        edges.push(target);
      }
    }
    graph.set(file, edges);
  }
  return { files, graph };
}

describe("architecture boundaries", () => {
  it("keeps core modules independent from ui", () => {
    const { files, graph } = importEdges();
    for (const file of files) {
      if (moduleOf(file) === "agent") {
        const edges = graph.get(file) ?? [];
        expect(edges.some((target) => moduleOf(target) === "ui")).toBe(false);
      }
    }
  });

  it("keeps tools independent from model", () => {
    const { files, graph } = importEdges();
    for (const file of files) {
      if (moduleOf(file) === "tools") {
        const edges = graph.get(file) ?? [];
        expect(edges.some((target) => moduleOf(target) === "model")).toBe(false);
      }
    }
  });

  it("has no circular imports", () => {
    const { files, graph } = importEdges();
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[][] = [];

    const visit = (node: string, stack: string[]) => {
      if (visiting.has(node)) {
        cycles.push([...stack.slice(stack.indexOf(node)), node]);
        return;
      }
      if (visited.has(node)) {
        return;
      }
      visiting.add(node);
      for (const next of graph.get(node) ?? []) {
        visit(next, [...stack, node]);
      }
      visiting.delete(node);
      visited.add(node);
    };

    for (const file of files) {
      visit(file, []);
    }

    expect(cycles).toEqual([]);
  });
});

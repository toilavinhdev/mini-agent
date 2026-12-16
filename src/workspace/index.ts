import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { globToRegExp, matchesGlob, normalizeRelative, normalizeSlashes } from "./glob.js";

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

const DEFAULT_IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const DEFAULT_IGNORED_FILES = new Set([".DS_Store"]);

interface IgnorePattern {
  pattern: string;
  regex: RegExp;
  hasSlash: boolean;
}

export interface WorkspaceOptions {
  root: string;
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

export class Workspace {
  readonly root: string;
  private readonly ignorePatterns: IgnorePattern[];

  constructor(options: WorkspaceOptions | string) {
    const rootInput = typeof options === "string" ? options : options.root;
    const absolute = resolve(rootInput);
    if (!existsSync(absolute)) {
      throw new WorkspaceError(`Workspace root does not exist: ${rootInput}`);
    }
    this.root = realpathSync(absolute);
    this.ignorePatterns = this.loadIgnorePatterns();
  }

  private loadIgnorePatterns(): IgnorePattern[] {
    const gitignorePath = resolve(this.root, ".gitignore");
    if (!existsSync(gitignorePath)) {
      return [];
    }
    let raw: string;
    try {
      raw = readFileSync(gitignorePath, "utf8");
    } catch {
      return [];
    }
    const patterns: IgnorePattern[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) {
        continue;
      }
      const pattern = normalizeRelative(trimmed.replace(/\/+$/, ""));
      if (!pattern) {
        continue;
      }
      patterns.push({
        pattern,
        regex: globToRegExp(pattern),
        hasSlash: pattern.includes("/"),
      });
    }
    return patterns;
  }

  resolvePath(inputPath: string): string {
    const raw = inputPath === "" ? "." : inputPath;
    const candidate = isAbsolute(raw) ? resolve(raw) : resolve(this.root, raw);
    if (!isInside(this.root, candidate)) {
      throw new WorkspaceError(`Path escapes workspace root: ${inputPath}`);
    }

    let ancestor = candidate;
    const missing: string[] = [];
    while (!existsSync(ancestor)) {
      const parent = dirname(ancestor);
      if (parent === ancestor) {
        break;
      }
      missing.unshift(basename(ancestor));
      ancestor = parent;
    }

    let realAncestor: string;
    try {
      realAncestor = realpathSync(ancestor);
    } catch {
      throw new WorkspaceError(`Path escapes workspace root: ${inputPath}`);
    }

    const finalPath = resolve(realAncestor, ...missing);
    if (!isInside(this.root, finalPath)) {
      throw new WorkspaceError(`Path escapes workspace root: ${inputPath}`);
    }

    if (existsSync(candidate)) {
      const real = realpathSync(candidate);
      if (!isInside(this.root, real)) {
        throw new WorkspaceError(`Path escapes workspace root: ${inputPath}`);
      }
      return real;
    }

    try {
      const stat = lstatSync(finalPath);
      if (stat.isSymbolicLink()) {
        const real = realpathSync(finalPath);
        if (!isInside(this.root, real)) {
          throw new WorkspaceError(`Path escapes workspace root: ${inputPath}`);
        }
        return real;
      }
    } catch (error) {
      if (error instanceof WorkspaceError) {
        throw error;
      }
      // Missing target is allowed (used when creating a new file).
    }

    return finalPath;
  }

  relativePath(absolutePath: string): string {
    return normalizeSlashes(relative(this.root, absolutePath));
  }

  isIgnored(relPath: string): boolean {
    const normalized = normalizeRelative(relPath);
    if (!normalized || normalized === ".") {
      return false;
    }
    const parts = normalized.split("/");
    for (const part of parts) {
      if (DEFAULT_IGNORED_DIRS.has(part) || DEFAULT_IGNORED_FILES.has(part)) {
        return true;
      }
    }
    for (const entry of this.ignorePatterns) {
      if (entry.hasSlash) {
        for (let index = 0; index < parts.length; index += 1) {
          const subPath = parts.slice(0, index + 1).join("/");
          if (matchesGlob(subPath, entry.pattern) && index === parts.length - 1) {
            return true;
          }
          if (index < parts.length - 1 && matchesGlob(subPath, entry.pattern)) {
            return true;
          }
        }
      } else {
        for (const part of parts) {
          if (entry.regex.test(part)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Convenience helper used by tools: resolve and return rel + abs. */
  resolve(inputPath: string): { absolute: string; relative: string } {
    const absolute = this.resolvePath(inputPath);
    return { absolute, relative: this.relativePath(absolute) };
  }
}

export * from "./glob.js";

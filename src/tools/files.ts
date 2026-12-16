import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { Workspace, WorkspaceError, matchesGlob } from "../workspace/index.js";
import { simpleDiff } from "./diff.js";
import type { ToolCtx, ToolDef } from "./types.js";

export interface FileToolLimits {
  maxGrepMatches: number;
  maxFindResults: number;
  maxListEntries: number;
}

export const DEFAULT_FILE_TOOL_LIMITS: FileToolLimits = {
  maxGrepMatches: 200,
  maxFindResults: 200,
  maxListEntries: 500,
};

function getWorkspace(ctx: ToolCtx): Workspace {
  return new Workspace(ctx.workspaceRoot);
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function countOccurrences(content: string, needle: string): number {
  let count = 0;
  let index = content.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = content.indexOf(needle, index + needle.length);
  }
  return count;
}

function wrapFsError(error: unknown, inputPath: string): never {
  if (error instanceof WorkspaceError) {
    throw error;
  }
  const code = errnoCode(error);
  if (code === "ENOENT") {
    throw new Error(`File not found: ${inputPath}`);
  }
  if (code === "EISDIR") {
    throw new Error(`Is a directory: ${inputPath}`);
  }
  if (code === "ENOTDIR") {
    throw new Error(`Not a directory: ${inputPath}`);
  }
  throw error instanceof Error ? error : new Error(String(error));
}

type FileEntry = { absolute: string; relative: string };

async function walkFiles(
  workspace: Workspace,
  startAbsolute: string,
  onFile: (entry: FileEntry) => boolean | Promise<boolean>,
): Promise<void> {
  const visit = async (dirAbsolute: string, relPrefix: string): Promise<boolean> => {
    const entries = await readdir(dirAbsolute, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relative = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (workspace.isIgnored(relative)) {
        continue;
      }
      const absolute = join(dirAbsolute, entry.name);
      if (entry.isDirectory()) {
        const shouldContinue = await visit(absolute, relative);
        if (!shouldContinue) {
          return false;
        }
      } else if (entry.isFile()) {
        const shouldContinue = await onFile({ absolute, relative });
        if (!shouldContinue) {
          return false;
        }
      }
    }
    return true;
  };
  await visit(startAbsolute, workspace.relativePath(startAbsolute));
}

const readFileSchema = z
  .object({
    path: z.string().min(1),
    offset: z.number().int().positive().optional(),
    limit: z.number().int().positive().optional(),
  })
  .strict();

const listDirSchema = z
  .object({
    path: z.string().min(1).optional(),
    depth: z.number().int().positive().max(10).optional(),
  })
  .strict();

const findFilesSchema = z
  .object({
    pattern: z.string().min(1),
    path: z.string().min(1).optional(),
  })
  .strict();

const grepSchema = z
  .object({
    pattern: z.string().min(1),
    path: z.string().min(1).optional(),
    glob: z.string().min(1).optional(),
  })
  .strict();

const writeFileSchema = z
  .object({
    path: z.string().min(1),
    content: z.string(),
  })
  .strict();

const editFileSchema = z
  .object({
    path: z.string().min(1),
    oldText: z.string().min(1),
    newText: z.string(),
  })
  .strict();

export function createFileTools(overrides: Partial<FileToolLimits> = {}): ToolDef[] {
  const limits: FileToolLimits = { ...DEFAULT_FILE_TOOL_LIMITS, ...overrides };

  const readFileTool: ToolDef<z.infer<typeof readFileSchema>> = {
    name: "read_file",
    description: "Read a text file, optionally a slice of lines (offset is 1-based).",
    actionClass: "read",
    inputSchema: readFileSchema,
    describe(input) {
      return `Read ${input.path}`;
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path);
      let content: string;
      try {
        const fileStat = await stat(target.absolute);
        if (fileStat.isDirectory()) {
          throw new Error(`Is a directory: ${input.path}`);
        }
        content = await readFile(target.absolute, "utf8");
      } catch (error) {
        wrapFsError(error, input.path);
      }
      const lines = content.split(/\r?\n/);
      const offset = input.offset ?? 1;
      const startIndex = offset - 1;
      const endIndex = input.limit === undefined ? lines.length : startIndex + input.limit;
      const selected = lines.slice(startIndex, endIndex).join("\n");
      return {
        content: selected,
        meta: { path: target.relative, offset, totalLines: lines.length },
      };
    },
  };

  const listDirTool: ToolDef<z.infer<typeof listDirSchema>> = {
    name: "list_dir",
    description: "List files and directories under a path, bounded by depth and entry count.",
    actionClass: "read",
    inputSchema: listDirSchema,
    describe(input) {
      return `List ${input.path ?? "."}`;
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path ?? ".");
      try {
        const targetStat = await stat(target.absolute);
        if (!targetStat.isDirectory()) {
          throw new Error(`Not a directory: ${input.path ?? "."}`);
        }
      } catch (error) {
        wrapFsError(error, input.path ?? ".");
      }

      const maxDepth = input.depth ?? 1;
      const results: string[] = [];
      let truncated = false;

      const visit = async (dirAbsolute: string, relPrefix: string, remainingDepth: number) => {
        if (truncated) {
          return;
        }
        const entries = await readdir(dirAbsolute, { withFileTypes: true });
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
          if (results.length >= limits.maxListEntries) {
            truncated = true;
            return;
          }
          const relative = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          if (workspace.isIgnored(relative)) {
            continue;
          }
          if (entry.isDirectory()) {
            results.push(`${relative}/`);
            if (remainingDepth > 1) {
              await visit(join(dirAbsolute, entry.name), relative, remainingDepth - 1);
            }
          } else if (entry.isFile()) {
            results.push(relative);
          }
        }
      };

      await visit(target.absolute, target.relative, maxDepth);
      const lines = results.length > 0 ? results : ["(empty)"];
      if (truncated) {
        lines.push(`[listing truncated at ${limits.maxListEntries} entries]`);
      }
      return {
        content: lines.join("\n"),
        meta: { path: target.relative, entries: results.length, truncated },
      };
    },
  };

  const findFilesTool: ToolDef<z.infer<typeof findFilesSchema>> = {
    name: "find_files",
    description: "Find files by glob pattern, relative to the workspace root.",
    actionClass: "read",
    inputSchema: findFilesSchema,
    describe(input) {
      return `Find files matching ${input.pattern}`;
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path ?? ".");
      const results: string[] = [];
      let truncated = false;

      try {
        const targetStat = await stat(target.absolute);
        if (targetStat.isFile()) {
          if (matchesGlob(target.relative, input.pattern)) {
            results.push(target.relative);
          }
        } else {
          await walkFiles(workspace, target.absolute, (entry) => {
            if (matchesGlob(entry.relative, input.pattern)) {
              results.push(entry.relative);
              if (results.length >= limits.maxFindResults) {
                truncated = true;
                return false;
              }
            }
            return true;
          });
        }
      } catch (error) {
        wrapFsError(error, input.path ?? ".");
      }

      const lines = results.length > 0 ? results : ["No files found."];
      if (truncated) {
        lines.push(`[results truncated at ${limits.maxFindResults} files]`);
      }
      return {
        content: lines.join("\n"),
        meta: { count: results.length, truncated },
      };
    },
  };

  const grepTool: ToolDef<z.infer<typeof grepSchema>> = {
    name: "grep",
    description: "Search file contents with a regular expression and return file:line:match.",
    actionClass: "read",
    inputSchema: grepSchema,
    describe(input) {
      return `Search ${input.pattern} in ${input.path ?? "."}`;
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path ?? ".");
      let regex: RegExp;
      try {
        regex = new RegExp(input.pattern);
      } catch (error) {
        throw new Error(
          `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }

      const matches: string[] = [];
      let truncated = false;

      const searchFile = async (file: FileEntry): Promise<boolean> => {
        if (input.glob && !matchesGlob(file.relative, input.glob)) {
          return true;
        }
        let content: string;
        try {
          content = await readFile(file.absolute, "utf8");
        } catch {
          return true;
        }
        if (content.includes("\u0000")) {
          return true;
        }
        const lines = content.split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? "";
          if (regex.test(line)) {
            matches.push(`${file.relative}:${index + 1}:${line}`);
            if (matches.length >= limits.maxGrepMatches) {
              truncated = true;
              return false;
            }
          }
        }
        return true;
      };

      try {
        const targetStat = await stat(target.absolute);
        if (targetStat.isFile()) {
          await searchFile({ absolute: target.absolute, relative: target.relative });
        } else {
          await walkFiles(workspace, target.absolute, searchFile);
        }
      } catch (error) {
        wrapFsError(error, input.path ?? ".");
      }

      const lines = matches.length > 0 ? matches : ["No matches."];
      if (truncated) {
        lines.push(`[results truncated at ${limits.maxGrepMatches} matches]`);
      }
      return {
        content: lines.join("\n"),
        meta: { matches: matches.length, truncated },
      };
    },
  };

  const writeFileTool: ToolDef<z.infer<typeof writeFileSchema>> = {
    name: "write_file",
    description: "Create or overwrite a file with the given content.",
    actionClass: "write",
    inputSchema: writeFileSchema,
    describe(input) {
      const bytes = Buffer.byteLength(input.content, "utf8");
      return `Write ${input.path} (${bytes} bytes)`;
    },
    async preview(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path);
      let existing = "";
      try {
        existing = await readFile(target.absolute, "utf8");
      } catch (error) {
        if (errnoCode(error) !== "ENOENT") {
          wrapFsError(error, input.path);
        }
      }
      return simpleDiff(target.relative, existing, input.content);
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path);
      try {
        try {
          const existing = await stat(target.absolute);
          if (existing.isDirectory()) {
            throw new Error(`Cannot write to directory: ${input.path}`);
          }
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") {
            throw error;
          }
        }
        await mkdir(dirname(target.absolute), { recursive: true });
        await writeFile(target.absolute, input.content, "utf8");
      } catch (error) {
        wrapFsError(error, input.path);
      }
      const bytes = Buffer.byteLength(input.content, "utf8");
      return {
        content: `Wrote ${bytes} bytes to ${target.relative}`,
        meta: { path: target.relative, bytes },
      };
    },
  };

  const editFileTool: ToolDef<z.infer<typeof editFileSchema>> = {
    name: "edit_file",
    description:
      "Replace exactly one occurrence of oldText with newText in a file. Fails unless the match is unique.",
    actionClass: "write",
    inputSchema: editFileSchema,
    describe(input) {
      return `Edit ${input.path} (replace unique match)`;
    },
    async preview(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path);
      let content: string;
      try {
        content = await readFile(target.absolute, "utf8");
      } catch (error) {
        wrapFsError(error, input.path);
      }
      const count = countOccurrences(content, input.oldText);
      if (count !== 1) {
        return `Edit ${target.relative}: oldText matches ${count} locations (must be unique)`;
      }
      const firstIndex = content.indexOf(input.oldText);
      const updated =
        content.slice(0, firstIndex) +
        input.newText +
        content.slice(firstIndex + input.oldText.length);
      return simpleDiff(target.relative, content, updated);
    },
    async execute(input, ctx) {
      const workspace = getWorkspace(ctx);
      const target = workspace.resolve(input.path);
      let content: string;
      try {
        content = await readFile(target.absolute, "utf8");
      } catch (error) {
        wrapFsError(error, input.path);
      }

      const count = countOccurrences(content, input.oldText);
      if (count === 0) {
        throw new Error(`oldText not found in ${target.relative}`);
      }
      if (count > 1) {
        throw new Error(`oldText is not unique in ${target.relative}: found ${count} occurrences`);
      }
      const firstIndex = content.indexOf(input.oldText);

      const updated =
        content.slice(0, firstIndex) +
        input.newText +
        content.slice(firstIndex + input.oldText.length);
      await writeFile(target.absolute, updated, "utf8");
      return {
        content: `Edited ${target.relative}`,
        meta: { path: target.relative, replacements: 1 },
      };
    },
  };

  return [readFileTool, listDirTool, findFilesTool, grepTool, writeFileTool, editFileTool];
}

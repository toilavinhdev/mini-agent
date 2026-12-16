// Thu thập thông tin workspace và nạp file chỉ dẫn của dự án (AGENTS.md, CLAUDE.md...).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { arch as processArch, release as osRelease, type as osType } from "node:os";
import { join, resolve } from "node:path";
import { Workspace } from "./index.js";

export interface VcsInfo {
  type: "git";
  branch: string;
  dirty: boolean;
  changedFiles: number;
}

export interface WorkspaceInfo {
  root: string;
  platform: string;
  os: string;
  arch: string;
  nodeVersion: string;
  vcs: VcsInfo | null;
}

export interface ProjectInstructions {
  files: string[];
  content: string;
}

export const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", ".mini-agent/INSTRUCTIONS.md"];

/** Chạy một lệnh git ngắn trong root, trả stdout hoặc null nếu lỗi/không phải repo. */
function runGit(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/** Phát hiện trạng thái git (branch, dirty, số file thay đổi); null nếu không phải repo. */
export function detectVcs(root: string): VcsInfo | null {
  let branch = runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!branch) {
    branch = runGit(root, ["branch", "--show-current"]);
  }
  if (!branch) {
    return null;
  }
  const status = runGit(root, ["status", "--porcelain"]) ?? "";
  const changedFiles = status.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  return {
    type: "git",
    branch,
    dirty: changedFiles > 0,
    changedFiles,
  };
}

/** Lấy thông tin workspace: root, OS, kiến trúc, Node và VCS. */
export function getWorkspaceInfo(rootInput: string): WorkspaceInfo {
  const root = resolve(rootInput);
  return {
    root,
    platform: process.platform,
    os: `${osType()} ${osRelease()}`,
    arch: processArch(),
    nodeVersion: process.version,
    vcs: detectVcs(root),
  };
}

/**
 * Đọc các file chỉ dẫn dự án theo thứ tự ưu tiên; bỏ qua file không tồn tại hoặc bị ignore.
 * Nội dung bị giới hạn kích thước để không chiếm quá nhiều context.
 */
export function loadProjectInstructions(
  rootInput: string,
  options: { candidates?: string[]; maxBytes?: number } = {},
): ProjectInstructions {
  const workspace = new Workspace({ root: rootInput });
  const candidates = options.candidates ?? INSTRUCTION_FILES;
  const maxBytes = options.maxBytes ?? 16_000;
  const files: string[] = [];
  const sections: string[] = [];

  for (const candidate of candidates) {
    const absolute = join(workspace.root, candidate);
    if (!existsSync(absolute)) {
      continue;
    }
    let relative: string;
    try {
      relative = workspace.relativePath(workspace.resolvePath(candidate));
    } catch {
      continue;
    }
    // Tôn trọng ignore: file chỉ dẫn bị .gitignore loại thì không nạp.
    if (relative !== candidate.replace(/\\/g, "/") || workspace.isIgnored(relative)) {
      continue;
    }
    let content: string;
    try {
      content = readFileSync(absolute, "utf8");
    } catch {
      continue;
    }
    if (Buffer.byteLength(content, "utf8") > maxBytes) {
      content = `${Buffer.from(content, "utf8").subarray(0, maxBytes).toString("utf8")}\n[instructions truncated]`;
    }
    files.push(relative);
    sections.push(`### ${relative}\n${content.trim()}`);
  }

  return { files, content: sections.join("\n\n") };
}

/** Phát hiện lệnh verify phổ biến từ scripts trong package.json (test/build/lint). */
export function detectProjectCommands(rootInput: string): string[] {
  const packagePath = join(resolve(rootInput), "package.json");
  if (!existsSync(packagePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    const scripts = parsed.scripts ?? {};
    const commands: string[] = [];
    if (typeof scripts.test === "string") {
      commands.push("npm test");
    }
    if (typeof scripts.build === "string") {
      commands.push("npm run build");
    }
    if (typeof scripts.lint === "string") {
      commands.push("npm run lint");
    }
    return commands;
  } catch {
    return [];
  }
}

import type { ActionClass, PermissionDecision, PermissionRule } from "../config/schema.js";
import type { PermissionSettings } from "../config/schema.js";
import type { ToolCall, ToolDef } from "../tools/types.js";
import { matchesGlob, normalizeRelative, normalizeSlashes } from "../workspace/glob.js";

export type { PermissionDecision, PermissionRule } from "../config/schema.js";

export interface PermissionEngineOptions {
  workspaceRoot?: string;
  /** Chế độ plan mode: chỉ cho phép tool read, chặn write/exec/network. */
  readOnly?: boolean;
}

export interface PermissionRequest {
  tool: string;
  actionClass: ActionClass;
  decision: "ask";
  arguments: unknown;
  summary: string;
  preview?: string;
}

export type ApprovalDecision = "allow" | "deny";
export type ApprovalHandler = (
  request: PermissionRequest,
) => ApprovalDecision | Promise<ApprovalDecision>;

const DECISION_PRIORITY: Record<PermissionDecision, number> = {
  deny: 3,
  ask: 2,
  allow: 1,
};

/**
 * Điểm độ cụ thể của rule: actionClass = 1; tool/path/commandPrefix = 2.
 * Rule càng cụ thể càng thắng rule chung (ví dụ path thắng actionClass).
 */
function ruleSpecificity(rule: PermissionRule): number {
  const match = rule.match;
  let score = 0;
  if (match.actionClass !== undefined) {
    score += 1;
  }
  if (match.tool !== undefined) {
    score += 2;
  }
  if (match.path !== undefined) {
    score += 2;
  }
  if (match.commandPrefix !== undefined) {
    score += 2;
  }
  return score;
}

/** Lấy arguments của tool call dưới dạng object để đọc path/command an toàn. */
function argumentsRecord(call: ToolCall): Record<string, unknown> {
  if (
    typeof call.arguments === "object" &&
    call.arguments !== null &&
    !Array.isArray(call.arguments)
  ) {
    return call.arguments as Record<string, unknown>;
  }
  return {};
}

/**
 * Chuẩn hóa path trong arguments để so rule. Chỉ xử lý lexically; việc chặn
 * thoát root vẫn do Workspace.resolvePath đảm nhiệm trước khi tool chạy.
 */
function callPath(call: ToolCall, workspaceRoot?: string): string | undefined {
  const args = argumentsRecord(call);
  const inputPath = args.path;
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    return undefined;
  }
  if (workspaceRoot) {
    // Keep lexical paths relative to the workspace root for rule matching;
    // actual confinement is enforced by Workspace.resolvePath before file access.
    const normalizedRoot = normalizeSlashes(workspaceRoot).replace(/\/+$/, "");
    const normalizedPath = normalizeSlashes(inputPath);
    if (normalizedPath.startsWith(`${normalizedRoot}/`)) {
      return normalizeRelative(normalizedPath.slice(normalizedRoot.length + 1));
    }
  }
  return normalizeRelative(inputPath);
}

/** Kiểm tra rule có khớp tool call không; các field trong `match` kết hợp AND. */
function ruleMatches(
  rule: PermissionRule,
  call: ToolCall,
  tool: ToolDef,
  workspaceRoot?: string,
): boolean {
  const match = rule.match;
  if (match.actionClass !== undefined && match.actionClass !== tool.actionClass) {
    return false;
  }
  if (match.tool !== undefined && match.tool !== call.name) {
    return false;
  }
  if (match.path !== undefined) {
    const path = callPath(call, workspaceRoot);
    if (path === undefined || !matchesGlob(path, match.path)) {
      return false;
    }
  }
  if (match.commandPrefix !== undefined) {
    const command = argumentsRecord(call).command;
    if (typeof command !== "string" || !command.startsWith(match.commandPrefix)) {
      return false;
    }
  }
  return true;
}

/**
 * Bộ quyết định allow/ask/deny cho tool call dựa trên defaults và rules từ config.
 * Thứ tự: rule cụ thể hơn thắng; cùng độ cụ thể thì deny > ask > allow.
 */
export class PermissionEngine {
  private readonly settings: PermissionSettings;
  private readonly workspaceRoot?: string;
  private readOnly: boolean;

  /** Lưu settings và workspace root dùng khi so khớp path trong rule. */
  constructor(settings: PermissionSettings, options: PermissionEngineOptions = {}) {
    this.settings = settings;
    this.workspaceRoot = options.workspaceRoot;
    this.readOnly = options.readOnly ?? false;
  }

  /** Bật/tắt plan mode (chỉ đọc, chờ người dùng duyệt rồi mới cho sửa). */
  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
  }

  /** Đang ở plan mode hay không. */
  get isReadOnly(): boolean {
    return this.readOnly;
  }

  /**
   * Trả quyết định permission cho tool call: không có rule khớp thì dùng default
   * theo actionClass; có rule thì chọn rule specificity cao nhất (hòa chọn deny).
   */
  evaluate(call: ToolCall, tool: ToolDef): PermissionDecision {
    // Plan mode chặn mọi hành động ngoài read, kể cả khi config cho phép.
    if (this.readOnly && tool.actionClass !== "read") {
      return "deny";
    }
    // Lọc toàn bộ rule khớp trước để so độ cụ thể và thứ tự ưu tiên.
    const matching = this.settings.rules.filter((rule) =>
      ruleMatches(rule, call, tool, this.workspaceRoot),
    );
    if (matching.length === 0) {
      return this.settings.defaults[tool.actionClass];
    }

    let best = matching[0];
    if (!best) {
      return this.settings.defaults[tool.actionClass];
    }
    let bestScore = ruleSpecificity(best);
    for (const rule of matching.slice(1)) {
      const score = ruleSpecificity(rule);
      if (
        score > bestScore ||
        (score === bestScore && DECISION_PRIORITY[rule.decision] > DECISION_PRIORITY[best.decision])
      ) {
        best = rule;
        bestScore = score;
      }
    }
    return best.decision;
  }

  /** Alias của `evaluate` dùng ở lớp executor. */
  authorize(call: ToolCall, tool: ToolDef): PermissionDecision {
    return this.evaluate(call, tool);
  }
}

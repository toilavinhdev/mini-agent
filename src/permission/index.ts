import type { ActionClass, PermissionDecision, PermissionRule } from "../config/schema.js";
import type { PermissionSettings } from "../config/schema.js";
import type { ToolCall, ToolDef } from "../tools/types.js";
import { matchesGlob, normalizeRelative, normalizeSlashes } from "../workspace/glob.js";

export type { PermissionDecision, PermissionRule } from "../config/schema.js";

export interface PermissionEngineOptions {
  workspaceRoot?: string;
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

export class PermissionEngine {
  private readonly settings: PermissionSettings;
  private readonly workspaceRoot?: string;

  constructor(settings: PermissionSettings, options: PermissionEngineOptions = {}) {
    this.settings = settings;
    this.workspaceRoot = options.workspaceRoot;
  }

  evaluate(call: ToolCall, tool: ToolDef): PermissionDecision {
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

  authorize(call: ToolCall, tool: ToolDef): PermissionDecision {
    return this.evaluate(call, tool);
  }
}

import type { Logger } from "../logging/index.js";
import { noopLogger, redactSecrets, redactValue } from "../logging/index.js";
import type { ApprovalHandler, PermissionEngine, PermissionRequest } from "../permission/index.js";
import type { ToolRegistry } from "./registry.js";
import type { ToolCall, ToolCtx, ToolDef, ToolOutput, ToolResult } from "./types.js";

export interface ToolExecutorOptions {
  registry: ToolRegistry;
  workspaceRoot: string;
  maxOutputBytes: number;
  permissionEngine: PermissionEngine;
  requestApproval?: ApprovalHandler;
  logger?: Logger;
}

export function truncateOutput(
  content: string,
  maxBytes: number,
): { content: string; truncated: boolean } {
  const totalBytes = Buffer.byteLength(content, "utf8");
  if (totalBytes <= maxBytes) {
    return { content, truncated: false };
  }
  const buffer = Buffer.from(content, "utf8");
  let head = buffer.subarray(0, maxBytes).toString("utf8");
  head = head.replace(/\uFFFD$/, "");
  const note = `\n\n[output truncated: ${totalBytes} bytes > ${maxBytes} bytes]`;
  return { content: `${head}${note}`, truncated: true };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ToolExecutor {
  private readonly registry: ToolRegistry;
  private readonly workspaceRoot: string;
  private readonly maxOutputBytes: number;
  private readonly permissionEngine: PermissionEngine;
  private readonly requestApproval?: ApprovalHandler;
  private readonly logger: Logger;

  constructor(options: ToolExecutorOptions) {
    this.registry = options.registry;
    this.workspaceRoot = options.workspaceRoot;
    this.maxOutputBytes = options.maxOutputBytes;
    this.permissionEngine = options.permissionEngine;
    this.requestApproval = options.requestApproval;
    this.logger = options.logger ?? noopLogger;
  }

  private async buildPreview(
    tool: ToolDef,
    input: unknown,
    ctx: ToolCtx,
  ): Promise<string | undefined> {
    try {
      if (tool.preview) {
        return await tool.preview(input, ctx);
      }
      if (tool.describe) {
        return tool.describe(input);
      }
      return undefined;
    } catch (error) {
      return `Preview unavailable: ${errorMessage(error)}`;
    }
  }

  async run(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    const tool = this.registry.get(call.name);
    if (!tool) {
      return {
        toolCallId: call.id,
        status: "error",
        content: `Unknown tool: ${call.name}`,
      };
    }

    const parsed = tool.inputSchema.safeParse(call.arguments);
    if (!parsed.success) {
      const details = parsed.error.issues
        .map((issue) => {
          const path = issue.path.map(String).join(".");
          return path ? `${path}: ${issue.message}` : issue.message;
        })
        .join("; ");
      return {
        toolCallId: call.id,
        status: "error",
        content: `Invalid input for ${tool.name}: ${details}`,
      };
    }

    const ctx: ToolCtx = {
      workspaceRoot: this.workspaceRoot,
      logger: this.logger,
      ...(signal ? { signal } : {}),
    };

    if (signal?.aborted) {
      return {
        toolCallId: call.id,
        status: "cancelled",
        content: `Tool ${tool.name} cancelled before execution`,
      };
    }

    let decision: string;
    try {
      decision = this.permissionEngine.authorize(call, tool);
    } catch (error) {
      return {
        toolCallId: call.id,
        status: "error",
        content: `Permission check failed: ${errorMessage(error)}`,
      };
    }

    if (decision === "deny") {
      return {
        toolCallId: call.id,
        status: "denied",
        content: `Tool ${tool.name} denied by permission policy`,
      };
    }

    if (decision === "ask") {
      if (!this.requestApproval) {
        return {
          toolCallId: call.id,
          status: "denied",
          content: `Tool ${tool.name} requires approval (no interactive approval available)`,
        };
      }
      const rawPreview = await this.buildPreview(tool, parsed.data, ctx);
      const summaryRaw = tool.describe ? tool.describe(parsed.data) : tool.name;
      const request: PermissionRequest = {
        tool: tool.name,
        actionClass: tool.actionClass,
        decision: "ask",
        arguments: redactValue(call.arguments),
        summary: redactSecrets(summaryRaw),
        ...(rawPreview !== undefined ? { preview: redactSecrets(rawPreview) } : {}),
      };
      let response: string;
      try {
        response = await this.requestApproval(request);
      } catch (error) {
        return {
          toolCallId: call.id,
          status: "denied",
          content: `Approval failed: ${errorMessage(error)}`,
        };
      }
      if (response !== "allow") {
        return {
          toolCallId: call.id,
          status: "denied",
          content: `Tool ${tool.name} denied by user`,
        };
      }
    }

    if (signal?.aborted) {
      return {
        toolCallId: call.id,
        status: "cancelled",
        content: `Tool ${tool.name} cancelled before execution`,
      };
    }

    let output: ToolOutput;
    try {
      output = await tool.execute(parsed.data, ctx);
    } catch (error) {
      if (signal?.aborted) {
        return {
          toolCallId: call.id,
          status: "cancelled",
          content: `Tool ${tool.name} cancelled`,
        };
      }
      return {
        toolCallId: call.id,
        status: "error",
        content: `Tool ${tool.name} failed: ${errorMessage(error)}`,
      };
    }

    if (signal?.aborted) {
      return {
        toolCallId: call.id,
        status: "cancelled",
        content: `Tool ${tool.name} cancelled`,
      };
    }

    const truncated = truncateOutput(output.content, this.maxOutputBytes);
    return {
      toolCallId: call.id,
      status: "ok",
      content: truncated.content,
      ...(truncated.truncated ? { truncated: true } : {}),
      ...(output.meta ? { meta: output.meta } : {}),
    };
  }
}

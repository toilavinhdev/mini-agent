import type { Logger } from "../logging/index.js";
import { noopLogger } from "../logging/index.js";
import type { ToolRegistry } from "./registry.js";
import type { ToolCall, ToolCtx, ToolDef, ToolOutput, ToolResult } from "./types.js";

export type AuthorizerDecision = "allow" | "ask" | "deny";

export interface ToolAuthorizer {
  authorize(call: ToolCall, tool: ToolDef): Promise<AuthorizerDecision> | AuthorizerDecision;
}

export interface ToolExecutorOptions {
  registry: ToolRegistry;
  workspaceRoot: string;
  maxOutputBytes: number;
  authorizer?: ToolAuthorizer;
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
  private readonly authorizer?: ToolAuthorizer;
  private readonly logger: Logger;

  constructor(options: ToolExecutorOptions) {
    this.registry = options.registry;
    this.workspaceRoot = options.workspaceRoot;
    this.maxOutputBytes = options.maxOutputBytes;
    this.authorizer = options.authorizer;
    this.logger = options.logger ?? noopLogger;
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

    if (signal?.aborted) {
      return {
        toolCallId: call.id,
        status: "cancelled",
        content: `Tool ${tool.name} cancelled before execution`,
      };
    }

    if (this.authorizer) {
      try {
        const decision = await this.authorizer.authorize(call, tool);
        if (decision === "deny" || decision === "ask") {
          return {
            toolCallId: call.id,
            status: "denied",
            content:
              decision === "deny"
                ? `Tool ${tool.name} denied by permission policy`
                : `Tool ${tool.name} requires approval (no interactive approval available)`,
          };
        }
      } catch (error) {
        return {
          toolCallId: call.id,
          status: "error",
          content: `Permission check failed: ${errorMessage(error)}`,
        };
      }
    }

    const ctx: ToolCtx = {
      workspaceRoot: this.workspaceRoot,
      logger: this.logger,
      ...(signal ? { signal } : {}),
    };

    let output: ToolOutput;
    try {
      output = await tool.execute(parsed.data, ctx);
    } catch (error) {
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

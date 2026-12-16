import type { Logger } from "../logging/index.js";
import { noopLogger, redactSecrets, redactValue } from "../logging/index.js";
import type { ApprovalHandler, PermissionEngine, PermissionRequest } from "../permission/index.js";
import { Workspace } from "../workspace/index.js";
import type { CheckpointManager } from "../workspace/checkpoint.js";
import type { ToolRegistry } from "./registry.js";
import type { ToolCall, ToolCtx, ToolDef, ToolOutput, ToolResult } from "./types.js";

export interface ToolExecutorOptions {
  registry: ToolRegistry;
  workspaceRoot: string;
  maxOutputBytes: number;
  permissionEngine: PermissionEngine;
  requestApproval?: ApprovalHandler;
  checkpoint?: CheckpointManager;
  logger?: Logger;
}

/**
 * Cắt output tool theo giới hạn byte UTF-8 và thêm dòng ghi chú rõ ràng cho model.
 * Cắt theo byte rồi bỏ ký tự thay thế cuối cùng để không làm hỏng chuỗi.
 */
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

/** Chuẩn hóa lỗi bất kỳ về chuỗi message để đưa vào ToolResult. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Thực thi tool theo pipeline: validate → permission/approval → execute → cắt output.
 * Mọi lỗi/từ chối/hủy đều được bọc thành đúng một `ToolResult`.
 */
export class ToolExecutor {
  private readonly registry: ToolRegistry;
  private readonly workspaceRoot: string;
  private readonly maxOutputBytes: number;
  private readonly permissionEngine: PermissionEngine;
  private readonly requestApproval?: ApprovalHandler;
  private readonly checkpoint?: CheckpointManager;
  private readonly logger: Logger;

  /** Lưu registry, permission engine, callback duyệt và giới hạn output. */
  constructor(options: ToolExecutorOptions) {
    this.registry = options.registry;
    this.workspaceRoot = options.workspaceRoot;
    this.maxOutputBytes = options.maxOutputBytes;
    this.permissionEngine = options.permissionEngine;
    this.requestApproval = options.requestApproval;
    this.checkpoint = options.checkpoint;
    this.logger = options.logger ?? noopLogger;
  }

  /**
   * Lấy preview cho yêu cầu duyệt (diff cho write/edit, summary cho tool khác).
   * Lỗi khi tạo preview không được làm hỏng luồng; trả chuỗi thông báo thay thế.
   */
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

  /** Chạy một tool call và luôn trả về đúng một ToolResult (ok/error/denied/cancelled). */
  async run(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    const tool = this.registry.get(call.name);
    if (!tool) {
      return {
        toolCallId: call.id,
        status: "error",
        content: `Unknown tool: ${call.name}`,
      };
    }

    // Validate input trước khi hỏi permission hoặc chạy tool.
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

    // Bước permission: deny dừng ngay; ask cần callback duyệt, không có callback thì từ chối.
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
      // Che bí mật trước khi đưa summary/preview/arguments sang UI hoặc log.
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

    // Với tool ghi file: lưu snapshot gốc trước khi execute để có thể rollback theo turn.
    if (this.checkpoint && tool.actionClass === "write") {
      const rawPath =
        typeof parsed.data === "object" && parsed.data !== null && "path" in parsed.data
          ? (parsed.data as { path?: unknown }).path
          : undefined;
      if (typeof rawPath === "string") {
        try {
          const workspace = new Workspace({ root: this.workspaceRoot });
          this.checkpoint.capture(workspace.resolvePath(rawPath));
        } catch {
          // Đường dẫn không hợp lệ sẽ do tool.execute báo lỗi; không chặn ở đây.
        }
      }
    }

    // Thực thi tool; lỗi thường trả status error, còn nếu đã abort thì coi là cancelled.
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

    // Chuẩn hóa output và cắt bớt nếu vượt giới hạn byte.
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

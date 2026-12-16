// Kiểu dữ liệu tool dùng chung; đặt ở đây để tools không phụ thuộc module model.
import type { ZodType } from "zod";
import type { ActionClass } from "../config/schema.js";
import type { Logger } from "../logging/index.js";

export type ToolCall = {
  id: string;
  name: string;
  arguments: unknown;
};

// Envelope kết quả: luôn đúng một result cho mỗi tool call.
export type ToolResult = {
  toolCallId: string;
  status: "ok" | "error" | "denied" | "cancelled";
  content: string;
  truncated?: boolean;
  meta?: Record<string, unknown>;
};

// Mô tả tool gửi cho model: JSON Schema được sinh từ zod inputSchema.
export type ToolSpec = {
  name: string;
  description: string;
  inputSchema: unknown;
  actionClass: ActionClass;
};

export type ToolCtx = {
  workspaceRoot: string;
  signal?: AbortSignal;
  logger: Logger;
};

export type ToolOutput = {
  content: string;
  meta?: Record<string, unknown>;
};

/**
 * Định nghĩa một tool: schema để validate input, actionClass cho permission,
 * mô tả/preview cho UI duyệt và hàm execute.
 */
export interface ToolDef<I = unknown> {
  name: string;
  description: string;
  actionClass: ActionClass;
  inputSchema: ZodType<I>;
  describe?(input: I): string;
  preview?(input: I, ctx: ToolCtx): Promise<string> | string;
  execute(input: I, ctx: ToolCtx): Promise<ToolOutput> | ToolOutput;
}

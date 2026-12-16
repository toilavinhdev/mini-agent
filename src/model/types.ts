// Kiểu dữ liệu trung lập giữa các provider; adapter tự chuyển đổi sang định dạng cụ thể.
import type { ToolCall, ToolSpec } from "../tools/types.js";

export type TextMessage = { role: "system" | "user"; content: string };
export type AssistantMessage = { role: "assistant"; content: string; toolCalls?: ToolCall[] };
export type ToolMessage = { role: "tool"; toolCallId: string; content: string; isError?: boolean };

export type Message = TextMessage | AssistantMessage | ToolMessage;

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type ModelStopReason = "end" | "tool_use" | "max_tokens" | "refusal";

export type ModelRequest = {
  messages: Message[];
  tools: ToolSpec[];
  system: string;
  maxTokens?: number;
  model: string;
};

export type ModelResponse = {
  text: string;
  toolCalls: ToolCall[];
  stopReason: ModelStopReason;
  usage: TokenUsage;
};

export interface ModelClient {
  complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse>;
}

export type ModelErrorKind =
  | "network"
  | "rate_limit"
  | "overloaded"
  | "refusal"
  | "truncated"
  | "auth"
  | "invalid_request"
  | "unknown";

/** Lỗi provider đã chuẩn hóa để loop/UI quyết định thông báo hoặc retry. */
export class ModelError extends Error {
  readonly kind: ModelErrorKind;
  readonly status?: number;

  constructor(
    kind: ModelErrorKind,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ModelError";
    this.kind = kind;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

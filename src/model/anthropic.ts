import type { Config } from "../config/schema.js";
import type { ToolCall } from "../tools/types.js";
import {
  ModelError,
  type Message,
  type ModelClient,
  type ModelEvent,
  type ModelRequest,
  type ModelResponse,
  type ModelStopReason,
} from "./types.js";

const ANTHROPIC_VERSION = "2023-06-01";

type FetchLike = typeof fetch;

export interface AnthropicModelClientOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  fetchImpl?: FetchLike;
}

type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

type AnthropicMessage = {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
};

type AnthropicResponse = {
  content?: unknown;
  stop_reason?: unknown;
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
};

/** Kiểm tra value là object thường (không phải mảng/null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Chuyển message trung lập sang định dạng Anthropic Messages:
 * - user → text.
 * - assistant → text block + tool_use blocks.
 * - tool result liên tiếp được gộp vào một user message chứa các tool_result blocks.
 * - message role system được bỏ qua (system đã truyền riêng qua request.system).
 */
function toAnthropicMessages(messages: Message[]): AnthropicMessage[] {
  const result: AnthropicMessage[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) {
      continue;
    }

    if (message.role === "system") {
      continue;
    }

    if (message.role === "user") {
      result.push({ role: "user", content: message.content });
      continue;
    }

    if (message.role === "assistant") {
      const blocks: AnthropicContentBlock[] = [];
      if (message.content.length > 0) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: isRecord(call.arguments) ? call.arguments : (call.arguments ?? {}),
        });
      }
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: "" });
      }
      result.push({ role: "assistant", content: blocks });
      continue;
    }

    if (message.role === "tool") {
      // Gom các tool message liên tiếp vào cùng một user message để đúng chuẩn Anthropic.
      const blocks: AnthropicContentBlock[] = [];
      let cursor = index;
      while (cursor < messages.length) {
        const current = messages[cursor];
        if (!current || current.role !== "tool") {
          break;
        }
        blocks.push({
          type: "tool_result",
          tool_use_id: current.toolCallId,
          content: current.content,
          ...(current.isError ? { is_error: true } : {}),
        });
        cursor += 1;
      }
      result.push({ role: "user", content: blocks });
      index = cursor - 1;
    }
  }

  return result;
}

/** Map stop_reason của Anthropic về kiểu trung lập; giá trị lạ coi như kết thúc bình thường. */
function mapStopReason(reason: unknown): ModelStopReason {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "end_turn":
    case "stop_sequence":
      return "end";
    default:
      return "end";
  }
}

/** Phân loại HTTP error của provider theo kind để loop/UI xử lý thống nhất. */
function errorKindForStatus(status: number): ModelError["kind"] {
  if (status === 401 || status === 403) {
    return "auth";
  }
  if (status === 429) {
    return "rate_limit";
  }
  if (status === 529 || status === 503 || status === 500 || status === 502 || status === 504) {
    return "overloaded";
  }
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    return "invalid_request";
  }
  return "unknown";
}

/** Parse JSON response của Anthropic: lấy text, tool_use blocks, usage và stop reason. */
function parseResponse(payload: unknown): ModelResponse {
  if (!isRecord(payload)) {
    throw new ModelError("unknown", "Provider response is not a JSON object");
  }
  const data = payload as AnthropicResponse;
  const blocks = Array.isArray(data.content) ? data.content : [];
  const textParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const block of blocks) {
    if (!isRecord(block)) {
      continue;
    }
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
    } else if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments: block.input ?? {},
      });
    }
  }

  const inputTokens =
    isRecord(data.usage) && typeof data.usage.input_tokens === "number"
      ? data.usage.input_tokens
      : 0;
  const outputTokens =
    isRecord(data.usage) && typeof data.usage.output_tokens === "number"
      ? data.usage.output_tokens
      : 0;

  return {
    text: textParts.join(""),
    toolCalls,
    stopReason: mapStopReason(data.stop_reason),
    usage: { inputTokens, outputTokens },
  };
}

/** Adapter gọi Anthropic Messages API (có thể trỏ vào DeepSeek `/anthropic`). */
export class AnthropicModelClient implements ModelClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly maxTokens: number;
  private readonly fetchImpl: FetchLike;

  /** Lưu cấu hình client; cho phép inject `fetchImpl` để test bằng mock HTTP server. */
  constructor(options: AnthropicModelClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.maxTokens = options.maxTokens ?? 4096;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Dựng body request Anthropic từ ModelRequest; bật `stream` khi cần SSE. */
  private buildBody(req: ModelRequest, stream: boolean): Record<string, unknown> {
    // Gộp system prompt chính và các message system (nếu có) vào field `system`.
    const systemMessages = req.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content);
    const system = [req.system, ...systemMessages].filter(Boolean).join("\n\n");
    return {
      model: req.model || this.model,
      max_tokens: req.maxTokens ?? this.maxTokens,
      ...(system ? { system } : {}),
      messages: toAnthropicMessages(req.messages),
      tools: req.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
      ...(stream ? { stream: true } : {}),
    };
  }

  /** Gửi HTTP request tới `/v1/messages` và đổi lỗi HTTP/mạng thành ModelError. */
  private async sendRequest(
    req: ModelRequest,
    signal: AbortSignal | undefined,
    stream: boolean,
  ): Promise<Response> {
    const body = this.buildBody(req, stream);
    let response: Response;
    try {
      // Nhờ fetch: lỗi mạng/abort được bọc thành ModelError kind network.
      response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": ANTHROPIC_VERSION,
          "x-api-key": this.apiKey,
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelError("network", `Provider request failed: ${message}`, { cause: error });
    }
    // Đọc body lỗi có giới hạn để tránh log quá dài, sau đó map sang ModelError.
    if (!response.ok) {
      let bodyText: string;
      try {
        bodyText = await response.text();
      } catch {
        bodyText = "";
      }
      const kind = errorKindForStatus(response.status);
      const suffix = bodyText ? `: ${bodyText.slice(0, 500)}` : "";
      throw new ModelError(kind, `Provider error ${response.status}${suffix}`, {
        status: response.status,
      });
    }
    return response;
  }

  /**
   * Gửi request dạng Anthropic Messages (không stream) và chuẩn hóa response/lỗi.
   * Gửi cả `x-api-key` và `Authorization: Bearer` để tương thích Anthropic và DeepSeek.
   */
  async complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
    const response = await this.sendRequest(req, signal, false);
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ModelError("unknown", `Invalid JSON from provider: ${message}`, { cause: error });
    }
    return parseResponse(payload);
  }

  /**
   * Stream SSE của Anthropic: ghép text_delta và tool_use input_json_delta,
   * theo dõi usage/stop_reason, cuối cùng phát một event `done`.
   */
  async *stream(req: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelEvent> {
    const response = await this.sendRequest(req, signal, true);
    if (!response.body) {
      throw new ModelError("unknown", "Provider returned an empty stream body");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason: ModelStopReason = "end";
    const toolBlocks = new Map<
      number,
      { id: string; name: string; json: string; initial?: unknown }
    >();
    const toolCalls: ToolCall[] = [];

    /** Xử lý một dòng `data:` của SSE; trả text delta cần yield (nếu có). */
    const handleData = (raw: string): string | undefined => {
      if (raw === "[DONE]") {
        return undefined;
      }
      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        return undefined;
      }
      if (!isRecord(event)) {
        return undefined;
      }
      const type = event.type;
      if (type === "message_start" && isRecord(event.message)) {
        const usage = isRecord(event.message.usage) ? event.message.usage : undefined;
        if (usage && typeof usage.input_tokens === "number") {
          inputTokens = usage.input_tokens;
        }
        if (usage && typeof usage.output_tokens === "number") {
          outputTokens = usage.output_tokens;
        }
        return undefined;
      }
      if (type === "content_block_start" && typeof event.index === "number") {
        const block = isRecord(event.content_block) ? event.content_block : undefined;
        if (
          block &&
          block.type === "tool_use" &&
          typeof block.id === "string" &&
          typeof block.name === "string"
        ) {
          toolBlocks.set(event.index, {
            id: block.id,
            name: block.name,
            json: "",
            initial: block.input,
          });
        }
        return undefined;
      }
      if (type === "content_block_delta" && typeof event.index === "number") {
        const delta = isRecord(event.delta) ? event.delta : undefined;
        if (delta?.type === "text_delta" && typeof delta.text === "string") {
          text += delta.text;
          return delta.text;
        }
        if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const toolBlock = toolBlocks.get(event.index);
          if (toolBlock) {
            toolBlock.json += delta.partial_json;
          }
        }
        return undefined;
      }
      if (type === "content_block_stop" && typeof event.index === "number") {
        const toolBlock = toolBlocks.get(event.index);
        if (toolBlock) {
          let args: unknown = toolBlock.initial ?? {};
          if (toolBlock.json.length > 0) {
            try {
              args = JSON.parse(toolBlock.json);
            } catch {
              args = toolBlock.initial ?? {};
            }
          }
          toolCalls.push({ id: toolBlock.id, name: toolBlock.name, arguments: args });
          toolBlocks.delete(event.index);
        }
        return undefined;
      }
      if (type === "message_delta") {
        const delta = isRecord(event.delta) ? event.delta : undefined;
        if (delta?.stop_reason !== undefined) {
          stopReason = mapStopReason(delta.stop_reason);
        }
        if (isRecord(event.usage) && typeof event.usage.output_tokens === "number") {
          outputTokens = event.usage.output_tokens;
        }
        return undefined;
      }
      if (type === "error") {
        const err = isRecord(event.error) ? event.error : undefined;
        const message = typeof err?.message === "string" ? err.message : "Provider stream error";
        const errorType = typeof err?.type === "string" ? err.type : "";
        const kind: ModelError["kind"] = errorType.includes("overloaded")
          ? "overloaded"
          : errorType.includes("rate_limit")
            ? "rate_limit"
            : errorType.includes("authentication")
              ? "auth"
              : "unknown";
        throw new ModelError(kind, message);
      }
      return undefined;
    };

    // Đọc stream theo từng line; mỗi event SSE nằm trên một dòng `data: ...`.
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        if (line.startsWith("data:")) {
          const delta = handleData(line.slice(5).trim());
          if (delta !== undefined) {
            yield { type: "text_delta", text: delta };
          }
        }
        newlineIndex = buffer.indexOf("\n");
      }
    }

    if (toolCalls.length > 0 && stopReason === "end") {
      stopReason = "tool_use";
    }
    yield {
      type: "done",
      response: { text, toolCalls, stopReason, usage: { inputTokens, outputTokens } },
    };
  }
}

/**
 * Tạo client từ config: ưu tiên API key trong biến môi trường `model.apiKeyEnv`,
 * sau đó fallback sang `model.apiKey` trong file config user/project.
 */
export function createAnthropicClientFromConfig(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike,
): AnthropicModelClient {
  const apiKey = env[config.model.apiKeyEnv] || config.model.apiKey;
  if (!apiKey) {
    throw new ModelError(
      "auth",
      `Missing API key: set ${config.model.apiKeyEnv} or model.apiKey in config`,
    );
  }
  return new AnthropicModelClient({
    baseUrl: config.model.baseUrl,
    apiKey,
    model: config.model.name,
    maxTokens: config.model.maxTokens,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

// Agent loop: user → model (stream/retry) → tool → tool result → model ... có giới hạn.
import type { Config } from "../config/schema.js";
import {
  ModelError,
  backoffDelay,
  isRetryableModelError,
  sleepWithAbort,
  type ModelClient,
  type ModelRequest,
  type ModelResponse,
} from "../model/index.js";
import type { ToolExecutor } from "../tools/executor.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolCall, ToolResult } from "../tools/types.js";
import type { CheckpointManager } from "../workspace/checkpoint.js";
import { compactContext, estimateContextTokens, type CompactionResult } from "./compaction.js";
import { ConversationContext } from "./context.js";
import type { AgentEvent, TurnEndReason } from "./events.js";
import { DEFAULT_SYSTEM_PROMPT } from "./system-prompt.js";
import { UsageTracker, type UsageTotals } from "./usage.js";

export { DEFAULT_SYSTEM_PROMPT };

export interface AgentLoopOptions {
  model: ModelClient;
  registry: ToolRegistry;
  executor: ToolExecutor;
  config: Config;
  systemPrompt?: string;
  onEvent?: (event: AgentEvent) => void;
  usageTracker?: UsageTracker;
  /** Checkpoint manager để bắt đầu turn mới (executor tự capture file khi ghi/sửa). */
  checkpoint?: CheckpointManager;
  /** Hàm tóm tắt tùy chọn khi compact context; mặc định tóm tắt cục bộ. */
  contextSummarizer?: (
    messages: Parameters<typeof compactContext>[0]["messages"],
  ) => string | Promise<string>;
}

export interface TurnResult {
  reason: TurnEndReason;
  steps: number;
  finalText: string;
  usage: UsageTotals;
  sessionUsage: UsageTotals;
  error?: string;
}

export interface ContextUsage {
  estimatedTokens: number;
  maxTokens: number;
  messageCount: number;
}

interface InvokeResult {
  response: ModelResponse;
  streamed: boolean;
}

/** Khóa ổn định cho một tool call (tên + arguments) để phát hiện hành động lặp. */
function actionKey(call: ToolCall): string {
  let args: string;
  try {
    args = JSON.stringify(call.arguments ?? null);
  } catch {
    args = String(call.arguments);
  }
  return `${call.name}:${args}`;
}

/**
 * Vòng lặp agent: đảm bảo mỗi tool call có đúng một result,
 * hỗ trợ stream, retry lỗi tạm thời, compact context và checkpoint theo turn.
 */
export class AgentLoop {
  private readonly model: ModelClient;
  private readonly registry: ToolRegistry;
  private readonly executor: ToolExecutor;
  private readonly config: Config;
  private readonly systemPrompt: string;
  private readonly onEvent?: (event: AgentEvent) => void;
  private readonly context = new ConversationContext();
  private readonly tracker: UsageTracker;
  private readonly checkpoint?: CheckpointManager;
  private readonly contextSummarizer?: AgentLoopOptions["contextSummarizer"];

  /** Nhận model, registry, executor và config; khởi tạo UsageTracker nếu chưa có. */
  constructor(options: AgentLoopOptions) {
    this.model = options.model;
    this.registry = options.registry;
    this.executor = options.executor;
    this.config = options.config;
    this.systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.onEvent = options.onEvent;
    this.checkpoint = options.checkpoint;
    this.contextSummarizer = options.contextSummarizer;
    this.tracker =
      options.usageTracker ??
      new UsageTracker({
        inputPerMillionUsd: options.config.model.pricing.inputPerMillionUsd,
        outputPerMillionUsd: options.config.model.pricing.outputPerMillionUsd,
      });
  }

  /** Trả bản sao lịch sử hội thoại hiện tại. */
  getMessages(): ReturnType<ConversationContext["snapshot"]> {
    return this.context.snapshot();
  }

  /** Thay toàn bộ lịch sử hội thoại (mở lại session hoặc khôi phục). */
  replaceMessages(messages: ReturnType<ConversationContext["snapshot"]>): void {
    this.context.replace(messages);
  }

  /** Xóa sạch lịch sử hội thoại của phiên hiện tại. */
  clearContext(): void {
    this.context.clear();
  }

  /** Thêm một message user vào context cho lượt kế tiếp (dùng cho /add file). */
  addContext(content: string): void {
    this.context.append({ role: "user", content });
  }

  /** Usage/cost cộng dồn của cả phiên. */
  get sessionUsage(): UsageTotals {
    return this.tracker.sessionUsage();
  }

  /** Ước lượng mức sử dụng context hiện tại so với ngưỡng cấu hình. */
  getContextUsage(): ContextUsage {
    const messages = this.context.snapshot();
    return {
      estimatedTokens: estimateContextTokens(messages, this.systemPrompt),
      maxTokens: this.config.limits.maxTokensContext,
      messageCount: messages.length,
    };
  }

  /** Ép compact context (dùng cho lệnh /summarize); trả kết quả để CLI hiển thị. */
  async compactContext(force = false): Promise<CompactionResult> {
    return await this.runCompaction(force);
  }

  /** Phát sự kiện cho UI/log. */
  private emit(event: AgentEvent): void {
    this.onEvent?.(event);
  }

  /** Thực hiện compact context và phát event nếu có thay đổi. */
  private async runCompaction(force: boolean): Promise<CompactionResult> {
    const result = await compactContext({
      messages: this.context.snapshot(),
      system: this.systemPrompt,
      maxTokens: this.config.limits.maxTokensContext,
      force,
      ...(this.contextSummarizer ? { summarize: this.contextSummarizer } : {}),
    });
    if (result.compacted) {
      this.context.replace(result.messages);
      this.emit({
        type: "context_compacted",
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
        droppedToolResults: result.droppedToolResults,
        summarized: result.summarized,
      });
    }
    return result;
  }

  /** Tự động compact trước khi gọi model nếu context gần đầy ngưỡng. */
  private async maybeCompactContext(): Promise<void> {
    await this.runCompaction(false);
  }

  /** Dựng request gửi model từ context hiện tại, tool specs và config model. */
  private buildRequest(): ModelRequest {
    return {
      messages: this.context.snapshot(),
      tools: this.registry.specs(),
      system: this.systemPrompt,
      model: this.config.model.name,
      maxTokens: this.config.model.maxTokens,
    };
  }

  /**
   * Gọi model (stream nếu provider hỗ trợ, fallback complete) kèm retry/backoff
   * cho lỗi tạm thời. Stream đã phát delta mà lỗi thì không retry để tránh lặp text.
   */
  private async invokeModel(
    request: ModelRequest,
    signal: AbortSignal | undefined,
    step: number,
  ): Promise<InvokeResult> {
    const modelConfig = this.config.model;
    for (let attempt = 0; attempt <= modelConfig.maxRetries; attempt += 1) {
      let emittedDelta = false;
      try {
        if (this.model.stream) {
          let doneResponse: ModelResponse | undefined;
          for await (const event of this.model.stream(request, signal)) {
            if (event.type === "text_delta") {
              if (event.text.length > 0) {
                emittedDelta = true;
                this.emit({ type: "text_delta", text: event.text });
              }
            } else {
              doneResponse = event.response;
            }
          }
          if (!doneResponse) {
            throw new ModelError("unknown", "Model stream ended without a done event");
          }
          return { response: doneResponse, streamed: emittedDelta };
        }
        const response = await this.model.complete(request, signal);
        return { response, streamed: false };
      } catch (error) {
        if (
          signal?.aborted ||
          emittedDelta ||
          attempt >= modelConfig.maxRetries ||
          !isRetryableModelError(error)
        ) {
          throw error;
        }
        const delayMs = backoffDelay(
          attempt,
          modelConfig.retryBaseDelayMs,
          modelConfig.retryMaxDelayMs,
        );
        this.emit({
          type: "model_retry",
          step,
          attempt: attempt + 1,
          delayMs,
          kind: error.kind,
          error: error.message,
        });
        await sleepWithAbort(delayMs, signal);
      }
    }
    throw new ModelError("unknown", "Model retry loop ended unexpectedly");
  }

  /** Ghi tool result vào context và phát event tương ứng. */
  private recordToolResult(call: ToolCall, result: ToolResult): void {
    this.context.append({
      role: "tool",
      toolCallId: call.id,
      content: result.content,
      ...(result.status === "ok" ? {} : { isError: true }),
    });
    this.emit({ type: "tool_result", call, result });
  }

  /**
   * Hủy một tool call chưa chạy: vẫn phát tool_call + tool_result cancelled
   * để giữ bất biến mỗi call có đúng một result.
   */
  private cancelCall(call: ToolCall, content: string): void {
    this.emit({ type: "tool_call", call });
    this.recordToolResult(call, {
      toolCallId: call.id,
      status: "cancelled",
      content,
    });
  }

  /**
   * Chạy một lượt hội thoại từ input của người dùng tới khi model kết thúc hoặc chạm
   * giới hạn (bước, chi phí, lặp hành động) hoặc bị abort.
   */
  async runTurn(userInput: string, signal?: AbortSignal): Promise<TurnResult> {
    this.checkpoint?.beginTurn();
    this.tracker.startTurn();
    this.context.append({ role: "user", content: userInput });
    this.emit({ type: "turn_start", userInput });

    const limits = this.config.limits;
    let steps = 0;
    let finalText = "";
    let reason: TurnEndReason = "end";
    let errorMessage: string | undefined;

    // Trạng thái phát hiện lặp: nhớ key hành động gần nhất và số lần lặp liên tiếp.
    let lastActionKey: string | undefined;
    let repeatCount = 0;

    // Tổng hợp kết quả cuối turn; dùng chung cho mọi nhánh dừng.
    const finish = (): TurnResult => {
      const usage = this.tracker.turnUsage();
      const sessionUsage = this.tracker.sessionUsage();
      this.emit({
        type: "turn_end",
        reason,
        steps,
        usage,
        sessionUsage,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
      return {
        reason,
        steps,
        finalText,
        usage,
        sessionUsage,
        ...(errorMessage ? { error: errorMessage } : {}),
      };
    };

    while (true) {
      // Kiểm tra điểm dừng trước khi gọi model.
      if (signal?.aborted) {
        reason = "aborted";
        break;
      }
      if (steps >= limits.maxStepsPerTurn) {
        reason = "max_steps";
        break;
      }

      // Compact context nếu gần đầy trước khi dựng request.
      await this.maybeCompactContext();

      steps += 1;
      const request = this.buildRequest();
      this.emit({ type: "model_start", step: steps, request });

      let response: ModelResponse;
      let streamed: boolean;
      try {
        const invoked = await this.invokeModel(request, signal, steps);
        response = invoked.response;
        streamed = invoked.streamed;
      } catch (error) {
        if (signal?.aborted) {
          reason = "aborted";
        } else {
          reason = "model_error";
          errorMessage = error instanceof Error ? error.message : String(error);
        }
        break;
      }

      // Ghi nhận usage và kiểm tra ngân sách trước khi cho phép chạy tool.
      const { turn: turnUsage, session: sessionUsage } = this.tracker.record(response.usage);
      this.emit({ type: "model_end", step: steps, response, streamed });
      finalText = response.text;
      this.context.append({
        role: "assistant",
        content: response.text,
        ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
      });

      // Vượt ngân sách: hủy mọi tool call của response để lịch sử vẫn hợp lệ.
      if (
        turnUsage.costUsd > limits.maxCostPerTurnUsd ||
        sessionUsage.costUsd > limits.maxCostPerSessionUsd
      ) {
        for (const call of response.toolCalls) {
          this.cancelCall(call, "Cancelled: cost limit exceeded");
        }
        reason = "cost_limit";
        break;
      }

      if (response.toolCalls.length === 0) {
        reason = "end";
        break;
      }

      // Chạy tool tuần tự; nếu dừng giữa chừng thì các call còn lại được đánh dấu cancelled.
      let stop = false;
      for (let index = 0; index < response.toolCalls.length; index += 1) {
        const call = response.toolCalls[index];
        if (!call) {
          continue;
        }

        if (signal?.aborted) {
          this.cancelCall(call, "Cancelled: turn aborted");
          for (const rest of response.toolCalls.slice(index + 1)) {
            this.cancelCall(rest, "Cancelled: turn aborted");
          }
          reason = "aborted";
          stop = true;
          break;
        }

        // Phát hiện lặp: cùng tool + cùng arguments xuất hiện liên tiếp tới ngưỡng.
        const key = actionKey(call);
        if (key === lastActionKey) {
          repeatCount += 1;
        } else {
          lastActionKey = key;
          repeatCount = 1;
        }
        if (repeatCount >= limits.repeatDetectionThreshold) {
          this.cancelCall(call, "Cancelled: repeated identical action detected");
          for (const rest of response.toolCalls.slice(index + 1)) {
            this.cancelCall(rest, "Cancelled: repeated identical action detected");
          }
          reason = "loop_detected";
          stop = true;
          break;
        }

        // Thực thi tool; lỗi tool đã được executor bọc thành ToolResult.
        this.emit({ type: "tool_call", call });
        const result = await this.executor.run(call, signal);
        this.recordToolResult(call, result);

        if (signal?.aborted) {
          for (const rest of response.toolCalls.slice(index + 1)) {
            this.cancelCall(rest, "Cancelled: turn aborted");
          }
          reason = "aborted";
          stop = true;
          break;
        }
      }

      if (stop) {
        break;
      }
    }

    return finish();
  }
}

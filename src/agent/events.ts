// Sự kiện phát ra từ agent loop; UI/log chỉ tiêu thụ các sự kiện này.
import type { ModelErrorKind, ModelRequest, ModelResponse } from "../model/types.js";
import type { ToolCall, ToolResult } from "../tools/types.js";
import type { UsageTotals } from "./usage.js";

export type TurnEndReason =
  "end" | "max_steps" | "loop_detected" | "cost_limit" | "aborted" | "model_error";

export type AgentEvent =
  | { type: "turn_start"; userInput: string }
  | { type: "model_start"; step: number; request: ModelRequest }
  | { type: "text_delta"; text: string }
  | {
      type: "model_retry";
      step: number;
      attempt: number;
      delayMs: number;
      kind: ModelErrorKind;
      error: string;
    }
  | { type: "model_end"; step: number; response: ModelResponse; streamed?: boolean }
  | {
      type: "context_compacted";
      tokensBefore: number;
      tokensAfter: number;
      droppedToolResults: number;
      summarized: boolean;
    }
  | { type: "tool_call"; call: ToolCall }
  | { type: "tool_result"; call: ToolCall; result: ToolResult }
  | {
      type: "turn_end";
      reason: TurnEndReason;
      steps: number;
      usage: UsageTotals;
      sessionUsage: UsageTotals;
      error?: string;
    };

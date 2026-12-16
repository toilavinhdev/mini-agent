// Sự kiện phát ra từ agent loop; UI/log chỉ tiêu thụ các sự kiện này.
import type { ModelResponse } from "../model/types.js";
import type { ToolCall, ToolResult } from "../tools/types.js";
import type { UsageTotals } from "./usage.js";

export type TurnEndReason =
  "end" | "max_steps" | "loop_detected" | "cost_limit" | "aborted" | "model_error";

export type AgentEvent =
  | { type: "turn_start"; userInput: string }
  | { type: "model_start"; step: number }
  | { type: "model_end"; step: number; response: ModelResponse }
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

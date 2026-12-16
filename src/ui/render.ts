// Render sự kiện agent ra terminal dạng text; không giữ trạng thái.
import type { AgentEvent } from "../agent/events.js";
import type { ToolResult } from "../tools/types.js";

// Giới hạn nội dung tool_result hiển thị trên terminal để tránh spam màn hình.
const MAX_UI_RESULT_CHARS = 2000;

/** Bọc text bằng mã màu ANSI nếu terminal hỗ trợ màu. */
function ansi(enabled: boolean, code: string, text: string): string {
  return enabled ? `\x1b[${code}m${text}\x1b[0m` : text;
}

/** Rút gọn arguments của tool call thành một dòng ngắn để hiển thị. */
function summarizeArgs(args: unknown): string {
  if (args === undefined) {
    return "";
  }
  let text: string;
  try {
    text = JSON.stringify(args);
  } catch {
    text = String(args);
  }
  if (text.length > 200) {
    return `${text.slice(0, 200)}...`;
  }
  return text;
}

/** Thụt lề nội dung tool result và cắt bớt nếu quá dài. */
function formatContent(content: string): string {
  if (content.length === 0) {
    return "  (empty)";
  }
  const clipped =
    content.length > MAX_UI_RESULT_CHARS
      ? `${content.slice(0, MAX_UI_RESULT_CHARS)}\n... (${content.length} chars total)`
      : content;
  return clipped
    .split(/\r?\n/)
    .map((line) => `  ${line}`)
    .join("\n");
}

/** Chọn mã màu ANSI theo trạng thái tool result. */
function statusColor(status: ToolResult["status"]): string {
  switch (status) {
    case "ok":
      return "32";
    case "error":
      return "31";
    case "denied":
      return "33";
    case "cancelled":
      return "35";
  }
}

/**
 * Render một sự kiện của agent ra output dạng text (có thể tô màu).
 * Chỉ đọc dữ liệu từ event; UI khác có thể thay thế hàm này.
 */
export function renderEvent(event: AgentEvent, output: NodeJS.WritableStream, color = false): void {
  switch (event.type) {
    case "turn_start":
      break;
    case "model_start":
      output.write(`${ansi(color, "36", `[model] step ${event.step}`)}\n`);
      break;
    case "text_delta":
      // Text stream được ghi trực tiếp khi tới; model_end sẽ không in lại.
      output.write(event.text);
      break;
    case "model_retry":
      output.write(
        `${ansi(color, "33", `[retry ${event.attempt}]`)} step ${event.step} ${event.kind}: ${event.error} (wait ${event.delayMs}ms)\n`,
      );
      break;
    case "context_compacted":
      output.write(
        `${ansi(color, "36", "[context]")} compacted tokens ${event.tokensBefore} -> ${event.tokensAfter} (dropped tools: ${event.droppedToolResults}, summarized: ${event.summarized})\n`,
      );
      break;
    case "model_end":
      if (event.streamed) {
        if (event.response.text.length > 0) {
          output.write("\n");
        }
      } else if (event.response.text.trim().length > 0) {
        output.write(`${ansi(color, "1", "assistant>")} ${event.response.text}\n`);
      }
      break;
    case "tool_call":
      output.write(
        `${ansi(color, "36", "->")} ${event.call.name}(${summarizeArgs(event.call.arguments)})\n`,
      );
      break;
    case "tool_result": {
      // Hiển thị trạng thái, cờ truncated và nội dung đã thụt lề.
      const status = event.result.status;
      const label = ansi(color, statusColor(status), `[${status}]`);
      const truncated = event.result.truncated ? " (output truncated)" : "";
      output.write(
        `${ansi(color, "36", "<-")} ${event.call.name} ${label}${truncated}\n${formatContent(event.result.content)}\n`,
      );
      break;
    }
    case "turn_end": {
      // Tóm tắt lý do dừng, số bước, token và chi phí turn/phiên.
      const usage = event.usage;
      const session = event.sessionUsage;
      const parts = [
        `reason=${event.reason}`,
        `steps=${event.steps}`,
        `tokens=${usage.inputTokens}/${usage.outputTokens}`,
        `cost=$${usage.costUsd.toFixed(6)}`,
      ];
      if (session) {
        parts.push(`session=$${session.costUsd.toFixed(6)}`);
      }
      if (event.error) {
        parts.push(`error=${event.error}`);
      }
      output.write(`${ansi(color, "36", "[done]")} ${parts.join(" ")}\n`);
      break;
    }
  }
}

/** Định dạng prompt xin phép trên terminal kèm preview (diff/nội dung) nếu có. */
export function formatPermissionPrompt(summary: string, preview?: string): string {
  const lines = [`\nPermission required: ${summary}`];
  if (preview) {
    lines.push("Preview:", preview);
  }
  lines.push("Allow? [y/N] ");
  return lines.join("\n");
}

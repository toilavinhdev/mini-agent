// Quản lý context: ước lượng token, bỏ tool result cũ và tóm tắt hội thoại khi gần đầy.
import type { Message } from "../model/types.js";

export interface CompactionOptions {
  messages: Message[];
  system?: string;
  maxTokens: number;
  /** Tỉ lệ bắt đầu compact so với maxTokens (mặc định 0.8). */
  thresholdRatio?: number;
  /** Số tool result gần nhất được giữ nguyên nội dung. */
  keepRecentToolResults?: number;
  /** Ép tóm tắt ngay cả khi chưa tới ngưỡng (/summarize). */
  force?: boolean;
  /** Hàm tóm tắt tùy chọn; mặc định dùng tóm tắt cục bộ deterministic. */
  summarize?: (messages: Message[]) => string | Promise<string>;
}

export interface CompactionResult {
  messages: Message[];
  compacted: boolean;
  droppedToolResults: number;
  summarized: boolean;
  summary?: string;
  tokensBefore: number;
  tokensAfter: number;
}

const OMITTED_TOOL_RESULT = "[tool result omitted to save context]";

/** Ước lượng token thô từ độ dài ký tự (~4 ký tự/token) để tránh phụ thuộc tokenizer. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Chuyển một message thành text để ước lượng token và trích xuất tóm tắt. */
function messageText(message: Message): string {
  if (message.role === "tool") {
    return `${message.toolCallId}: ${message.content}`;
  }
  if (message.role === "assistant") {
    const calls = (message.toolCalls ?? [])
      .map((call) => `${call.name}(${JSON.stringify(call.arguments ?? {})})`)
      .join(", ");
    return `${message.content}${calls ? ` [tools: ${calls}]` : ""}`;
  }
  return message.content;
}

/** Ước lượng tổng token của system prompt + toàn bộ message trong context. */
export function estimateContextTokens(messages: Message[], system = ""): number {
  let total = estimateTokens(system);
  for (const message of messages) {
    total += estimateTokens(messageText(message)) + 4;
  }
  return total;
}

/**
 * Thay nội dung các tool result cũ (trừ `keepRecent` cái gần nhất) bằng ghi chú ngắn
 * để giải phóng context mà vẫn giữ cấu trúc hội thoại hợp lệ.
 */
function dropOldToolResults(
  messages: Message[],
  keepRecent: number,
): { messages: Message[]; dropped: number } {
  const toolIndexes: number[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role === "tool") {
      toolIndexes.push(index);
    }
  }
  const keepFrom = Math.max(0, toolIndexes.length - keepRecent);
  const dropSet = new Set(toolIndexes.slice(0, keepFrom));
  let dropped = 0;
  const result = messages.map((message, index) => {
    if (!dropSet.has(index) || message.role !== "tool") {
      return message;
    }
    if (message.content === OMITTED_TOOL_RESULT) {
      return message;
    }
    dropped += 1;
    return { ...message, content: OMITTED_TOOL_RESULT };
  });
  return { messages: result, dropped };
}

/** Cắt ngắn text một dòng để đưa vào tóm tắt cục bộ. */
function clip(text: string, max = 240): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > max ? `${singleLine.slice(0, max)}...` : singleLine;
}

/**
 * Tóm tắt cục bộ không gọi model: giữ mục tiêu, các dòng quyết định,
 * tiến độ gần nhất và việc còn lại dựa trên nội dung hội thoại.
 */
export function summarizeLocally(messages: Message[]): string {
  const firstUser = messages.find((message) => message.role === "user");
  const decisionLines: string[] = [];
  const assistantTexts: string[] = [];
  for (const message of messages) {
    if (message.role === "assistant" && message.content.trim().length > 0) {
      assistantTexts.push(clip(message.content));
    }
    const text = messageText(message);
    for (const line of text.split(/\r?\n/)) {
      if (/(decision|decided|chốt|quyết định)/i.test(line) && line.trim().length > 0) {
        decisionLines.push(clip(line, 200));
      }
    }
  }
  const users = messages.filter((message) => message.role === "user");
  const lastUser = users.at(-1);
  const lines = ["[Tóm tắt hội thoại trước]"];
  if (firstUser && firstUser.role === "user") {
    lines.push(`Mục tiêu: ${clip(firstUser.content, 400)}`);
  }
  if (decisionLines.length > 0) {
    lines.push("Quyết định:");
    for (const decision of decisionLines.slice(-5)) {
      lines.push(`- ${decision}`);
    }
  }
  if (assistantTexts.length > 0) {
    lines.push("Tiến độ gần nhất:");
    for (const progress of assistantTexts.slice(-3)) {
      lines.push(`- ${progress}`);
    }
  }
  if (lastUser && lastUser.role === "user" && lastUser !== firstUser) {
    lines.push(`Việc còn lại / yêu cầu gần nhất: ${clip(lastUser.content, 400)}`);
  }
  return lines.join("\n");
}

/**
 * Compact context khi vượt ngưỡng (hoặc khi force):
 * 1. Bỏ nội dung tool result cũ.
 * 2. Tóm tắt phần hội thoại cũ, giữ lại các message gần nhất và không cắt giữa
 *    cặp assistant(toolCalls)/tool results.
 */
export async function compactContext(options: CompactionOptions): Promise<CompactionResult> {
  const system = options.system ?? "";
  const tokensBefore = estimateContextTokens(options.messages, system);
  const threshold = options.maxTokens * (options.thresholdRatio ?? 0.8);
  if (!options.force && tokensBefore <= threshold) {
    return {
      messages: options.messages,
      compacted: false,
      droppedToolResults: 0,
      summarized: false,
      tokensBefore,
      tokensAfter: tokensBefore,
    };
  }

  // Bước 1: lược bỏ nội dung tool result cũ trước khi cân nhắc tóm tắt.
  const dropped = dropOldToolResults(options.messages, options.keepRecentToolResults ?? 4);
  const tokensAfterDrop = estimateContextTokens(dropped.messages, system);
  let summarized = false;
  let summary: string | undefined;
  let resultMessages = dropped.messages;

  // Bước 2: nếu vẫn quá ngưỡng hoặc force thì tóm tắt phần đầu, giữ đuôi gần nhất.
  if (options.force || tokensAfterDrop > threshold) {
    // Khi force (/summarize) giữ ít message hơn để chắc chắn có phần được tóm tắt.
    const keepCount = options.force ? 2 : 6;
    const desiredCut = Math.max(0, dropped.messages.length - keepCount);
    let cut = desiredCut;
    // Không cắt vào giữa nhóm tool results: lùi về trước assistant chứa tool call.
    while (cut > 0 && dropped.messages[cut]?.role === "tool") {
      cut -= 1;
    }
    if (cut > 0) {
      const oldMessages = dropped.messages.slice(0, cut);
      const summarize = options.summarize ?? summarizeLocally;
      summary = await summarize(oldMessages);
      summarized = true;
      const summaryContent = summary.startsWith("[Tóm tắt")
        ? summary
        : `[Tóm tắt hội thoại trước]\n${summary}`;
      const tail = dropped.messages.slice(cut);
      // Nếu message kế tiếp cũng là user thì gộp tóm tắt vào đó để không tạo 2 user liên tiếp.
      if (tail[0]?.role === "user") {
        const firstTail = tail[0];
        resultMessages = [
          { role: "user", content: `${summaryContent}\n\n${firstTail.content}` },
          ...tail.slice(1),
        ];
      } else {
        resultMessages = [{ role: "user", content: summaryContent }, ...tail];
      }
    }
  }

  const tokensAfter = estimateContextTokens(resultMessages, system);
  return {
    messages: resultMessages,
    compacted: dropped.dropped > 0 || summarized,
    droppedToolResults: dropped.dropped,
    summarized,
    ...(summary ? { summary } : {}),
    tokensBefore,
    tokensAfter,
  };
}

import { describe, expect, it } from "vitest";
import {
  compactContext,
  estimateContextTokens,
  summarizeLocally,
} from "../../src/agent/compaction.js";
import type { Message } from "../../src/model/index.js";

/** Tạo một tool result giả với nội dung dài để test việc lược bỏ. */
function toolMessage(id: string, content: string): Message {
  return { role: "tool", toolCallId: id, content };
}

describe("context compaction", () => {
  it("estimates tokens from system prompt and messages", () => {
    const messages: Message[] = [{ role: "user", content: "hello world" }];
    const withoutSystem = estimateContextTokens(messages);
    const withSystem = estimateContextTokens(messages, "system prompt");
    expect(withoutSystem).toBeGreaterThan(0);
    expect(withSystem).toBeGreaterThan(withoutSystem);
  });

  it("drops only old tool results and keeps recent ones", async () => {
    const messages: Message[] = [
      { role: "user", content: "goal" },
      toolMessage("t1", "old result 1"),
      toolMessage("t2", "old result 2"),
      toolMessage("t3", "recent result 3"),
      toolMessage("t4", "recent result 4"),
    ];
    const result = await compactContext({
      messages,
      maxTokens: 100_000,
      keepRecentToolResults: 2,
      force: true,
    });
    const toolContents = result.messages
      .filter((message) => message.role === "tool")
      .map((message) => (message.role === "tool" ? message.content : ""));
    expect(toolContents[0]).toBe("[tool result omitted to save context]");
    expect(toolContents[1]).toBe("[tool result omitted to save context]");
    expect(toolContents[2]).toBe("recent result 3");
    expect(toolContents[3]).toBe("recent result 4");
    expect(result.droppedToolResults).toBe(2);
  });

  it("summarizes long conversations keeping goal and decisions under the limit", async () => {
    const messages: Message[] = [
      { role: "user", content: "Goal: fix bug X in parser" },
      { role: "assistant", content: "Decision: keep API stable" },
      toolMessage("t1", "x".repeat(400)),
      { role: "user", content: "progress check" },
      { role: "assistant", content: "still working" },
      { role: "user", content: "recent request" },
      { role: "assistant", content: "recent progress" },
    ];
    const result = await compactContext({
      messages,
      maxTokens: 200,
      force: true,
      keepRecentToolResults: 0,
    });
    expect(result.summarized).toBe(true);
    expect(result.tokensAfter).toBeLessThan(result.tokensBefore);
    const summary = result.messages[0];
    expect(summary?.role).toBe("user");
    const text = summary?.role === "user" ? summary.content : "";
    expect(text).toContain("Goal: fix bug X in parser");
    expect(text).toContain("Decision: keep API stable");
    // Message kế tiếp không phải tool (không cắt giữa assistant/tool result).
    expect(result.messages[1]?.role).not.toBe("tool");
  });

  it("uses a custom summarizer when provided", async () => {
    const messages: Message[] = [
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
      { role: "user", content: "third" },
      { role: "assistant", content: "fourth" },
    ];
    const result = await compactContext({
      messages,
      maxTokens: 100,
      force: true,
      summarize: () => "CUSTOM SUMMARY",
    });
    const first = result.messages[0];
    expect(first?.role === "user" ? first.content : "").toContain("CUSTOM SUMMARY");
  });

  it("summarizeLocally extracts goal, decisions, progress and remaining work", () => {
    const summary = summarizeLocally([
      { role: "user", content: "Goal: migrate config" },
      { role: "assistant", content: "Decision: use JSON" },
      { role: "assistant", content: "Implemented loader" },
      { role: "user", content: "Now add tests" },
    ]);
    expect(summary).toContain("Mục tiêu: Goal: migrate config");
    expect(summary).toContain("Decision: use JSON");
    expect(summary).toContain("Implemented loader");
    expect(summary).toContain("Now add tests");
  });
});

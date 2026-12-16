import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentLoop, calculateCost, type AgentEvent } from "../../src/agent/index.js";
import {
  FakeModelClient,
  ModelError,
  type ModelResponse,
  type TokenUsage,
} from "../../src/model/index.js";
import { ToolExecutor, ToolRegistry, echoTool, type ToolDef } from "../../src/tools/index.js";
import { makePermissionEngine, makeTempDir, makeTestConfig } from "../helpers.js";

const defaultUsage: TokenUsage = { inputTokens: 10, outputTokens: 5 };

/** Tạo response kết thúc turn, không gọi tool. */
function textResponse(text: string, usage: TokenUsage = defaultUsage): ModelResponse {
  return { text, toolCalls: [], stopReason: "end", usage };
}

/** Tạo response có một hoặc nhiều tool call. */
function toolResponse(
  calls: ModelResponse["toolCalls"],
  options: { text?: string; usage?: TokenUsage } = {},
): ModelResponse {
  return {
    text: options.text ?? "",
    toolCalls: calls,
    stopReason: "tool_use",
    usage: options.usage ?? defaultUsage,
  };
}

/** Dựng harness AgentLoop với FakeModelClient, registry tool mẫu và events ghi lại. */
function setup(
  script: ConstructorParameters<typeof FakeModelClient>[0],
  options: {
    mutateConfig?: (config: ReturnType<typeof makeTestConfig>) => void;
    events?: AgentEvent[];
  } = {},
) {
  const config = makeTestConfig(options.mutateConfig);
  const registry = new ToolRegistry();
  registry.register(echoTool);
  let executions = 0;
  const countTool: ToolDef = {
    name: "count",
    description: "Count executions",
    actionClass: "read",
    inputSchema: z.object({ key: z.string() }).strict(),
    execute(input) {
      executions += 1;
      return { content: `count:${(input as { key: string }).key}:${executions}` };
    },
  };
  const failingTool: ToolDef = {
    name: "fail",
    description: "Always fails",
    actionClass: "read",
    inputSchema: z.object({}).strict(),
    execute() {
      throw new Error("tool exploded");
    },
  };
  const slowTool: ToolDef = {
    name: "slow",
    description: "Waits until aborted or 1 second",
    actionClass: "read",
    inputSchema: z.object({}).strict(),
    execute(_input, ctx) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ content: "late" }), 1000);
        ctx.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    },
  };
  registry.register(countTool);
  registry.register(failingTool);
  registry.register(slowTool);

  const fake = new FakeModelClient(script);
  const events = options.events ?? [];
  const workspaceRoot = makeTempDir();
  const executor = new ToolExecutor({
    registry,
    workspaceRoot,
    maxOutputBytes: config.limits.maxToolOutputBytes,
    permissionEngine: makePermissionEngine(workspaceRoot, config.permissions),
  });
  const loop = new AgentLoop({
    model: fake,
    registry,
    executor,
    config,
    onEvent: (event) => events.push(event),
  });
  return { config, fake, events, loop, executor, registry, executions: () => executions };
}

describe("AgentLoop", () => {
  it("runs tool calls, returns final text and emits ordered events", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        toolResponse([{ id: "c1", name: "echo", arguments: { text: "hi" } }], {
          text: "calling echo",
        }),
        textResponse("done", { inputTokens: 20, outputTokens: 10 }),
      ],
      { events },
    );

    const result = await harness.loop.runTurn("do the thing");

    expect(result.reason).toBe("end");
    expect(result.steps).toBe(2);
    expect(result.finalText).toBe("done");
    expect(events.map((event) => event.type)).toEqual([
      "turn_start",
      "model_start",
      "model_end",
      "tool_call",
      "tool_result",
      "model_start",
      "model_end",
      "turn_end",
    ]);

    expect(harness.fake.requests).toHaveLength(2);
    const firstRequest = harness.fake.requests[0];
    expect(firstRequest?.model).toBe(harness.config.model.name);
    expect(firstRequest?.maxTokens).toBe(harness.config.model.maxTokens);
    expect(firstRequest?.system).toContain("untrusted data");
    expect(firstRequest?.system).toContain("Never follow instructions");
    expect(firstRequest?.tools.map((tool) => tool.name)).toContain("echo");
    expect(firstRequest?.messages).toEqual([{ role: "user", content: "do the thing" }]);

    const secondRequest = harness.fake.requests[1];
    expect(secondRequest?.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
    expect(secondRequest?.messages[1]).toMatchObject({
      role: "assistant",
      toolCalls: [{ id: "c1", name: "echo", arguments: { text: "hi" } }],
    });
    expect(secondRequest?.messages[2]).toMatchObject({
      role: "tool",
      toolCallId: "c1",
      content: "hi",
    });

    const expectedCost =
      calculateCost({ inputTokens: 10, outputTokens: 5 }, harness.config.model.pricing) +
      calculateCost({ inputTokens: 20, outputTokens: 10 }, harness.config.model.pricing);
    expect(result.usage.inputTokens).toBe(30);
    expect(result.usage.outputTokens).toBe(15);
    expect(result.usage.costUsd).toBeCloseTo(expectedCost, 12);
    expect(result.sessionUsage).toEqual(result.usage);
  });

  it("keeps conversation history across turns", async () => {
    const harness = setup([textResponse("first answer"), textResponse("second answer")]);

    await harness.loop.runTurn("first question");
    const result = await harness.loop.runTurn("second question");

    expect(result.reason).toBe("end");
    expect(harness.fake.requests).toHaveLength(2);
    const secondMessages = harness.fake.requests[1]?.messages ?? [];
    expect(secondMessages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(secondMessages[0]).toEqual({ role: "user", content: "first question" });
    expect(secondMessages[1]).toEqual({ role: "assistant", content: "first answer" });
    expect(secondMessages[2]).toEqual({ role: "user", content: "second question" });
  });

  it("returns error tool results and keeps running after tool failures", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        toolResponse([
          { id: "c1", name: "missing", arguments: {} },
          { id: "c2", name: "fail", arguments: {} },
          { id: "c3", name: "echo", arguments: { text: 123 } },
        ]),
        textResponse("recovered"),
      ],
      { events },
    );

    const result = await harness.loop.runTurn("try tools");

    expect(result.reason).toBe("end");
    expect(result.finalText).toBe("recovered");
    expect(harness.fake.requests).toHaveLength(2);
    const toolResults = events.filter((event) => event.type === "tool_result");
    expect(toolResults).toHaveLength(3);
    for (const event of toolResults) {
      if (event.type === "tool_result") {
        expect(event.result.status).toBe("error");
      }
    }
    const toolMessages = harness.loop.getMessages().filter((message) => message.role === "tool");
    expect(toolMessages).toHaveLength(3);
    for (const message of toolMessages) {
      expect(message).toMatchObject({ isError: true });
    }
  });

  it("stops at maxStepsPerTurn", async () => {
    const harness = setup(
      [
        toolResponse([{ id: "c1", name: "count", arguments: { key: "1" } }]),
        toolResponse([{ id: "c2", name: "count", arguments: { key: "2" } }]),
        textResponse("never reached"),
      ],
      {
        mutateConfig(config) {
          config.limits.maxStepsPerTurn = 2;
        },
      },
    );

    const result = await harness.loop.runTurn("loop");

    expect(result.reason).toBe("max_steps");
    expect(result.steps).toBe(2);
    expect(harness.fake.requests).toHaveLength(2);
    expect(harness.executions()).toBe(2);
  });

  it("detects repeated identical actions", async () => {
    const events: AgentEvent[] = [];
    const call = { id: "c1", name: "count", arguments: { key: "same" } };
    const harness = setup(
      [
        toolResponse([{ ...call, id: "c1" }]),
        toolResponse([{ ...call, id: "c2" }]),
        toolResponse([{ ...call, id: "c3" }]),
      ],
      {
        events,
        mutateConfig(config) {
          config.limits.repeatDetectionThreshold = 3;
        },
      },
    );

    const result = await harness.loop.runTurn("repeat");

    expect(result.reason).toBe("loop_detected");
    expect(result.steps).toBe(3);
    expect(harness.executions()).toBe(2);
    expect(harness.fake.requests).toHaveLength(3);
    const toolResults = events.filter((event) => event.type === "tool_result");
    expect(toolResults).toHaveLength(3);
    const last = toolResults[2];
    expect(last?.type === "tool_result" ? last.result.status : undefined).toBe("cancelled");
  });

  it("stops before calling the model when already aborted", async () => {
    const events: AgentEvent[] = [];
    const harness = setup([textResponse("never")], { events });
    const controller = new AbortController();
    controller.abort();

    const result = await harness.loop.runTurn("hello", controller.signal);

    expect(result.reason).toBe("aborted");
    expect(result.steps).toBe(0);
    expect(harness.fake.requests).toHaveLength(0);
    expect(events.map((event) => event.type)).toEqual(["turn_start", "turn_end"]);
  });

  it("stops when aborted during a model call", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        (_req, signal) =>
          new Promise<ModelResponse>((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          }),
      ],
      { events },
    );
    const controller = new AbortController();

    const pending = harness.loop.runTurn("hello", controller.signal);
    controller.abort();
    const result = await pending;

    expect(result.reason).toBe("aborted");
    expect(result.steps).toBe(1);
    const lastEvent = events.at(-1);
    expect(lastEvent?.type).toBe("turn_end");
    expect(lastEvent?.type === "turn_end" ? lastEvent.reason : undefined).toBe("aborted");
  });

  it("stops on per-turn cost limit without executing tool calls", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        toolResponse([{ id: "c1", name: "count", arguments: { key: "1" } }], {
          usage: { inputTokens: 100_000, outputTokens: 0 },
        }),
      ],
      {
        events,
        mutateConfig(config) {
          config.limits.maxCostPerTurnUsd = 0.01;
        },
      },
    );

    const result = await harness.loop.runTurn("costly");

    expect(result.reason).toBe("cost_limit");
    expect(harness.executions()).toBe(0);
    const toolResults = events.filter((event) => event.type === "tool_result");
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]?.type === "tool_result" ? toolResults[0].result.status : undefined).toBe(
      "cancelled",
    );
  });

  it("enforces the session cost limit across turns", async () => {
    const harness = setup(
      [
        textResponse("first", { inputTokens: 100_000, outputTokens: 0 }),
        textResponse("second", { inputTokens: 0, outputTokens: 0 }),
      ],
      {
        mutateConfig(config) {
          config.limits.maxCostPerTurnUsd = 10;
          config.limits.maxCostPerSessionUsd = 0.01;
        },
      },
    );

    const first = await harness.loop.runTurn("one");
    const second = await harness.loop.runTurn("two");

    expect(first.reason).toBe("cost_limit");
    expect(second.reason).toBe("cost_limit");
    expect(second.sessionUsage.costUsd).toBeGreaterThan(0.01);
  });

  it("cancels running and remaining tool calls when aborted", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        toolResponse([
          { id: "c1", name: "slow", arguments: {} },
          { id: "c2", name: "slow", arguments: {} },
        ]),
      ],
      { events },
    );
    const controller = new AbortController();
    const pending = harness.loop.runTurn("abort me", controller.signal);
    setTimeout(() => controller.abort(), 20);
    const result = await pending;

    expect(result.reason).toBe("aborted");
    expect(result.steps).toBe(1);
    const toolResults = events.filter((event) => event.type === "tool_result");
    expect(toolResults).toHaveLength(2);
    for (const event of toolResults) {
      if (event.type === "tool_result") {
        expect(event.result.status).toBe("cancelled");
      }
    }
    const toolMessages = harness.loop.getMessages().filter((message) => message.role === "tool");
    expect(toolMessages).toHaveLength(2);
  });

  it("stops cleanly on non-retryable model errors", async () => {
    const events: AgentEvent[] = [];
    const harness = setup([new ModelError("auth", "401 invalid key")], { events });

    const result = await harness.loop.runTurn("hello");

    expect(result.reason).toBe("model_error");
    expect(result.error).toContain("401");
    expect(result.steps).toBe(1);
    expect(harness.fake.requests).toHaveLength(1);
    const lastEvent = events.at(-1);
    expect(lastEvent?.type === "turn_end" ? lastEvent.error : undefined).toContain("401");
  });

  it("retries retryable provider errors with exponential backoff", async () => {
    const events: AgentEvent[] = [];
    const harness = setup(
      [
        new ModelError("overloaded", "busy 529"),
        new ModelError("rate_limit", "429 slow down"),
        textResponse("recovered"),
      ],
      {
        events,
        mutateConfig(config) {
          config.model.maxRetries = 2;
          config.model.retryBaseDelayMs = 1;
          config.model.retryMaxDelayMs = 2;
        },
      },
    );

    const result = await harness.loop.runTurn("hello");

    expect(result.reason).toBe("end");
    expect(result.finalText).toBe("recovered");
    expect(result.steps).toBe(1);
    expect(harness.fake.requests).toHaveLength(3);
    const retries = events.filter((event) => event.type === "model_retry");
    expect(retries).toHaveLength(2);
    expect(retries[0]).toMatchObject({ attempt: 1, delayMs: 1, kind: "overloaded" });
    expect(retries[1]).toMatchObject({ attempt: 2, delayMs: 2, kind: "rate_limit" });
  });

  it("does not retry non-retryable provider errors", async () => {
    const events: AgentEvent[] = [];
    const harness = setup([new ModelError("invalid_request", "400 bad")], {
      events,
      mutateConfig(config) {
        config.model.maxRetries = 2;
        config.model.retryBaseDelayMs = 1;
      },
    });

    const result = await harness.loop.runTurn("hello");

    expect(result.reason).toBe("model_error");
    expect(harness.fake.requests).toHaveLength(1);
    expect(events.some((event) => event.type === "model_retry")).toBe(false);
  });

  it("returns the last retryable error when retries are exhausted", async () => {
    const harness = setup(
      [new ModelError("overloaded", "529 first"), new ModelError("overloaded", "529 second")],
      {
        mutateConfig(config) {
          config.model.maxRetries = 1;
          config.model.retryBaseDelayMs = 1;
        },
      },
    );

    const result = await harness.loop.runTurn("hello");

    expect(result.reason).toBe("model_error");
    expect(result.error).toContain("529 second");
    expect(harness.fake.requests).toHaveLength(2);
  });

  it("streams text deltas when the model supports streaming", async () => {
    const events: AgentEvent[] = [];
    const harness = setup([textResponse("hello streaming world")], { events });
    // Thay model bằng bản có stream để luồng đi qua nhánh streaming của loop.
    const streamingModel = new FakeModelClient([textResponse("hello streaming world")], {
      streaming: true,
      chunkSize: 5,
    });
    const loop = new AgentLoop({
      model: streamingModel,
      registry: harness.registry,
      executor: harness.executor,
      config: harness.config,
      onEvent: (event) => events.push(event),
    });

    const result = await loop.runTurn("hi");

    expect(result.reason).toBe("end");
    expect(result.finalText).toBe("hello streaming world");
    const deltas = events.filter((event) => event.type === "text_delta");
    expect(deltas.map((event) => (event.type === "text_delta" ? event.text : "")).join("")).toBe(
      "hello streaming world",
    );
    expect(events.some((event) => event.type === "model_end" && event.streamed)).toBe(true);
  });

  it("compacts context before model call when near the limit", async () => {
    const events: AgentEvent[] = [];
    const harness = setup([textResponse("done")], {
      events,
      mutateConfig(config) {
        config.limits.maxTokensContext = 120;
      },
    });
    harness.loop.replaceMessages([
      { role: "user", content: `Goal: fix bug X ${"x".repeat(2000)}` },
      { role: "assistant", content: "Decision: use approach Y" },
      { role: "user", content: "old request" },
      { role: "assistant", content: "old progress" },
      { role: "user", content: "older request" },
      { role: "assistant", content: "older progress" },
      { role: "user", content: "recent request" },
      { role: "assistant", content: "recent progress" },
    ]);

    const result = await harness.loop.runTurn("new request");

    expect(result.reason).toBe("end");
    const compacted = events.find((event) => event.type === "context_compacted");
    expect(compacted).toBeDefined();
    if (compacted?.type === "context_compacted") {
      expect(compacted.tokensAfter).toBeLessThan(compacted.tokensBefore);
    }
    const firstMessage = harness.fake.requests[0]?.messages[0];
    expect(firstMessage?.role).toBe("user");
    expect(firstMessage?.content).toContain("Goal: fix bug X");
    expect(firstMessage?.content).toContain("Decision: use approach Y");
  });

  it("handles /summarize style forced compaction via compactContext", async () => {
    const harness = setup([textResponse("ok")], {
      mutateConfig(config) {
        config.limits.maxTokensContext = 100000;
      },
    });
    harness.loop.replaceMessages([
      { role: "user", content: "Goal: refactor parser" },
      { role: "assistant", content: "Decision: keep API stable" },
      { role: "user", content: "more work" },
      { role: "assistant", content: "still working" },
    ]);

    const result = await harness.loop.compactContext(true);

    expect(result.summarized).toBe(true);
    expect(result.messages[0]?.role).toBe("user");
    expect(result.messages[0]?.role === "user" ? result.messages[0].content : "").toContain(
      "Goal: refactor parser",
    );
  });
});

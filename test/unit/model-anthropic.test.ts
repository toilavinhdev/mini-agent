import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  AnthropicModelClient,
  ModelError,
  createAnthropicClientFromConfig,
  type Message,
  type ModelRequest,
} from "../../src/model/index.js";
import { makeTestConfig } from "../helpers.js";

interface CapturedRequest {
  url?: string;
  method?: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

/** Dựng mock HTTP server tạm, ghi lại request và tự đóng sau khi test xong. */
async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
  run: (baseUrl: string, captured: CapturedRequest[]) => Promise<void>,
): Promise<void> {
  const captured: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(body) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      captured.push({
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: parsed,
      });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}/anthropic`, captured);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

/** Tạo ModelRequest mẫu với một tool echo để test adapter. */
function makeRequest(messages: Message[] = [{ role: "user", content: "hi" }]): ModelRequest {
  return {
    model: "deepseek-chat",
    system: "system prompt",
    maxTokens: 1024,
    messages,
    tools: [
      {
        name: "echo",
        description: "Echo text",
        actionClass: "read",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
    ],
  };
}

describe("AnthropicModelClient", () => {
  it("sends Anthropic-format request and parses text, tool calls and usage", async () => {
    const messages: Message[] = [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "toolu_0", name: "echo", arguments: { text: "a" } }],
      },
      { role: "tool", toolCallId: "toolu_0", content: "a" },
      { role: "tool", toolCallId: "toolu_1", content: "failed", isError: true },
    ];

    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            content: [
              { type: "text", text: "Hello" },
              { type: "tool_use", id: "toolu_2", name: "echo", input: { text: "hi" } },
            ],
            stop_reason: "tool_use",
            usage: { input_tokens: 11, output_tokens: 7 },
          }),
        );
      },
      async (baseUrl, captured) => {
        const client = new AnthropicModelClient({
          baseUrl,
          apiKey: "test-key",
          model: "deepseek-chat",
          maxTokens: 512,
        });
        const response = await client.complete(makeRequest(messages));

        const request = captured[0];
        expect(request?.url).toBe("/anthropic/v1/messages");
        expect(request?.method).toBe("POST");
        expect(request?.headers["x-api-key"]).toBe("test-key");
        expect(request?.headers.authorization).toBe("Bearer test-key");
        expect(request?.headers["anthropic-version"]).toBe("2023-06-01");
        expect(request?.body.model).toBe("deepseek-chat");
        expect(request?.body.max_tokens).toBe(1024);
        expect(request?.body.system).toBe("system prompt");
        expect(request?.body.tools).toEqual([
          {
            name: "echo",
            description: "Echo text",
            input_schema: { type: "object", properties: { text: { type: "string" } } },
          },
        ]);
        expect(request?.body.messages).toEqual([
          { role: "user", content: "hi" },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "toolu_0", name: "echo", input: { text: "a" } }],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "toolu_0", content: "a" },
              { type: "tool_result", tool_use_id: "toolu_1", content: "failed", is_error: true },
            ],
          },
        ]);

        expect(response).toEqual({
          text: "Hello",
          toolCalls: [{ id: "toolu_2", name: "echo", arguments: { text: "hi" } }],
          stopReason: "tool_use",
          usage: { inputTokens: 11, outputTokens: 7 },
        });
      },
    );
  });

  it("streams SSE text deltas and tool_use input_json_delta", async () => {
    const sse = [
      { type: "message_start", message: { usage: { input_tokens: 9, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "toolu_1", name: "echo", input: {} },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"text":"hi"}' },
      },
      { type: "content_block_stop", index: 1 },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 7 },
      },
      { type: "message_stop" },
    ]
      .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join("");

    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "text/event-stream");
        res.end(`${sse}data: [DONE]\n\n`);
      },
      async (baseUrl, captured) => {
        const client = new AnthropicModelClient({ baseUrl, apiKey: "k", model: "m" });
        const events = [];
        for await (const event of client.stream(makeRequest())) {
          events.push(event);
        }
        expect(captured[0]?.body.stream).toBe(true);
        const text = events
          .filter((event) => event.type === "text_delta")
          .map((event) => (event.type === "text_delta" ? event.text : ""))
          .join("");
        expect(text).toBe("Hello");
        const done = events.find((event) => event.type === "done");
        expect(done?.type === "done" ? done.response : undefined).toEqual({
          text: "Hello",
          toolCalls: [{ id: "toolu_1", name: "echo", arguments: { text: "hi" } }],
          stopReason: "tool_use",
          usage: { inputTokens: 9, outputTokens: 7 },
        });
      },
    );
  });

  it("maps stop reasons and handles assistant text blocks", async () => {
    const responses = [
      { content: [{ type: "text", text: "done" }], stop_reason: "end_turn" },
      { content: [{ type: "text", text: "cut" }], stop_reason: "max_tokens" },
      { content: [], stop_reason: "refusal" },
      { content: [{ type: "text", text: "stop" }], stop_reason: "stop_sequence" },
    ];
    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(responses.shift()));
      },
      async (baseUrl) => {
        const client = new AnthropicModelClient({ baseUrl, apiKey: "k", model: "m" });
        const req = makeRequest([
          { role: "system", content: "extra system" },
          ...makeRequest().messages,
        ]);
        const first = await client.complete(req);
        expect(first.stopReason).toBe("end");
        expect(first.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
        expect((await client.complete(req)).stopReason).toBe("max_tokens");
        expect((await client.complete(req)).stopReason).toBe("refusal");
        expect((await client.complete(req)).stopReason).toBe("end");
      },
    );
  });

  it("maps HTTP errors to ModelError kinds", async () => {
    const cases: Array<{ status: number; kind: ModelError["kind"] }> = [
      { status: 401, kind: "auth" },
      { status: 403, kind: "auth" },
      { status: 429, kind: "rate_limit" },
      { status: 503, kind: "overloaded" },
      { status: 529, kind: "overloaded" },
      { status: 400, kind: "invalid_request" },
      { status: 418, kind: "unknown" },
    ];

    for (const testCase of cases) {
      await withServer(
        (_req, res) => {
          res.statusCode = testCase.status;
          res.end("provider error body");
        },
        async (baseUrl) => {
          const client = new AnthropicModelClient({ baseUrl, apiKey: "k", model: "m" });
          await expect(client.complete(makeRequest())).rejects.toMatchObject({
            name: "ModelError",
            kind: testCase.kind,
            status: testCase.status,
          });
        },
      );
    }
  });

  it("maps network failures and invalid JSON to ModelError", async () => {
    const client = new AnthropicModelClient({
      baseUrl: "http://127.0.0.1:1/anthropic",
      apiKey: "k",
      model: "m",
    });
    await expect(client.complete(makeRequest())).rejects.toMatchObject({
      name: "ModelError",
      kind: "network",
    });

    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end("not json");
      },
      async (baseUrl) => {
        const invalidJsonClient = new AnthropicModelClient({ baseUrl, apiKey: "k", model: "m" });
        await expect(invalidJsonClient.complete(makeRequest())).rejects.toMatchObject({
          name: "ModelError",
          kind: "unknown",
        });
      },
    );
  });

  it("creates a client from env API key or config.model.apiKey fallback", async () => {
    const config = makeTestConfig();
    expect(() => createAnthropicClientFromConfig(config, {})).toThrowError(ModelError);

    const configWithKey = makeTestConfig((draft) => {
      draft.model.apiKey = "config-key-secret";
    });
    expect(createAnthropicClientFromConfig(configWithKey, {})).toBeInstanceOf(AnthropicModelClient);

    // Env vẫn thắng config; kiểm tra header thực tế gửi lên mock server.
    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
      },
      async (baseUrl, captured) => {
        const keyConfig = makeTestConfig((draft) => {
          draft.model.baseUrl = baseUrl;
          draft.model.apiKey = "config-key-secret";
        });
        const fromConfig = createAnthropicClientFromConfig(keyConfig, {});
        await fromConfig.complete(makeRequest());
        expect(captured[0]?.headers["x-api-key"]).toBe("config-key-secret");

        const fromEnv = createAnthropicClientFromConfig(keyConfig, {
          DEEPSEEK_API_KEY: "env-key-secret",
        });
        await fromEnv.complete(makeRequest());
        expect(captured[1]?.headers["x-api-key"]).toBe("env-key-secret");
      },
    );
  });
});

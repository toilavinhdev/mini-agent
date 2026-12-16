import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  JsonlLogger,
  redactSecrets,
  redactValue,
  withRedaction,
  type Logger,
} from "../../src/logging/index.js";
import { makeTempDir } from "../helpers.js";

describe("secret redaction", () => {
  it("redacts env secret values and common secret patterns", () => {
    const env = { DEEPSEEK_API_KEY: "my-very-secret-token-123" };
    const text = [
      "env key: my-very-secret-token-123",
      "api: sk-abcdef1234567890",
      "Authorization: Bearer abcdefgh12345678",
      "x-api-key: another-secret-value",
    ].join("\n");

    const redacted = redactSecrets(text, env);

    expect(redacted).not.toContain("my-very-secret-token-123");
    expect(redacted).not.toContain("sk-abcdef1234567890");
    expect(redacted).not.toContain("abcdefgh12345678");
    expect(redacted).not.toContain("another-secret-value");
    expect(redacted).toContain("[REDACTED]");
  });

  it("redacts nested values recursively", () => {
    const env = { API_TOKEN: "token-value-123456" };
    const value = {
      command: "curl -H 'x-api-key: abcdefgh12345678'",
      nested: ["sk-1234567890abcdef", 42, null],
    };
    const redacted = redactValue(value, env) as {
      command: string;
      nested: Array<unknown>;
    };
    expect(redacted.command).not.toContain("abcdefgh12345678");
    expect(redacted.command).toContain("[REDACTED]");
    expect(redacted.nested[0]).toBe("[REDACTED]");
    expect(redacted.nested[1]).toBe(42);
    expect(redacted.nested[2]).toBeNull();
  });

  it("wraps a logger to redact messages and metadata", () => {
    const calls: Array<{ level: string; message: string; meta: unknown }> = [];
    const inner: Logger = {
      debug(message, meta) {
        calls.push({ level: "debug", message, meta });
      },
      info(message, meta) {
        calls.push({ level: "info", message, meta });
      },
      warn(message, meta) {
        calls.push({ level: "warn", message, meta });
      },
      error(message, meta) {
        calls.push({ level: "error", message, meta });
      },
    };
    const logger = withRedaction(inner, { MOCK_SECRET: "secret-value-123456" });

    logger.info("using secret-value-123456", { header: "Bearer abcdefgh12345678" });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.message).not.toContain("secret-value-123456");
    expect(JSON.stringify(calls[0]?.meta)).not.toContain("abcdefgh12345678");
    expect(calls[0]?.message).toContain("[REDACTED]");
  });

  it("writes redacted JSONL lines with timestamp and level", async () => {
    const dir = makeTempDir();
    const filePath = join(dir, "logs", "agent.jsonl");
    const logger = new JsonlLogger({
      filePath,
      env: { DEEPSEEK_API_KEY: "my-secret-key-value-123" },
    });
    logger.debug("debug msg");
    logger.info("request with my-secret-key-value-123", {
      header: "Bearer abcdefgh12345678",
      nested: { key: "sk-1234567890abcdef" },
    });
    logger.warn("warn msg");
    logger.error("error msg", "string secret my-secret-key-value-123");
    await logger.close();

    const lines = readFileSync(filePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(4);
    expect(lines.map((line) => line.level)).toEqual(["debug", "info", "warn", "error"]);
    for (const line of lines) {
      expect(typeof line.ts).toBe("string");
      expect(typeof line.message).toBe("string");
    }
    const serialized = JSON.stringify(lines);
    expect(serialized).not.toContain("my-secret-key-value-123");
    expect(serialized).not.toContain("abcdefgh12345678");
    expect(serialized).not.toContain("sk-1234567890abcdef");
    expect(serialized).toContain("[REDACTED]");
  });
});

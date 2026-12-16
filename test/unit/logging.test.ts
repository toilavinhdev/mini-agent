import { describe, expect, it } from "vitest";
import { redactSecrets, redactValue, withRedaction, type Logger } from "../../src/logging/index.js";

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
});

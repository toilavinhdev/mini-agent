import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_CONFIG_PATH, loadConfig } from "../../src/config/index.js";

/** Tạo cặp thư mục home/project tạm cho test ưu tiên config. */
function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "mini-agent-config-"));
  const home = join(root, "home");
  const cwd = join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  return { root, home, cwd };
}

/** Ghi object JSON ra file, tự tạo thư mục cha. */
function writeJson(path: string, value: unknown) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value), "utf8");
}

describe("loadConfig", () => {
  it("loads and validates the core default config", () => {
    const { home, cwd } = makeWorkspace();
    const config = loadConfig({ cwd, homeDir: home, env: {} });

    expect(config.model.provider).toBe("anthropic");
    expect(config.model.baseUrl).toBe("https://api.deepseek.com/anthropic");
    expect(config.model.name).toBe("deepseek-chat");
    expect(config.model.apiKeyEnv).toBe("DEEPSEEK_API_KEY");
    expect(config.limits.maxStepsPerTurn).toBe(25);
    expect(config.limits.maxCostPerTurnUsd).toBe(0.1);
    expect(config.limits.maxCostPerSessionUsd).toBe(1);
    expect(config.permissions.defaults).toEqual({
      read: "allow",
      write: "ask",
      exec: "ask",
      network: "deny",
    });
  });

  it("does not include secrets in config", () => {
    const { home, cwd } = makeWorkspace();
    const config = loadConfig({ cwd, homeDir: home, env: {} });
    expect(JSON.stringify(config)).not.toContain("sk-");
    expect(Object.keys(config.model)).not.toContain("apiKey");
  });

  it("merges core < user < project < env in order", () => {
    const { home, cwd } = makeWorkspace();
    writeJson(join(home, ".mini-agent", "config.json"), {
      limits: { maxStepsPerTurn: 10 },
      model: { name: "user-model" },
    });
    writeJson(join(cwd, ".mini-agent.json"), {
      limits: { maxStepsPerTurn: 15 },
    });

    const config = loadConfig({
      cwd,
      homeDir: home,
      env: { MINI_AGENT_MAX_STEPS: "20" },
    });

    expect(config.limits.maxStepsPerTurn).toBe(20);
    expect(config.model.name).toBe("user-model");
  });

  it("deep merges and preserves untouched defaults", () => {
    const { home, cwd } = makeWorkspace();
    writeJson(join(cwd, ".mini-agent.json"), {
      limits: { maxStepsPerTurn: 12 },
      model: { pricing: { outputPerMillionUsd: 2 } },
    });

    const config = loadConfig({ cwd, homeDir: home, env: {} });

    expect(config.limits.maxStepsPerTurn).toBe(12);
    expect(config.limits.maxCostPerTurnUsd).toBe(0.1);
    expect(config.model.pricing.outputPerMillionUsd).toBe(2);
    expect(config.model.pricing.inputPerMillionUsd).toBe(0.27);
  });

  it("loads model.apiKey from user/project config with project overriding user", () => {
    const { home, cwd } = makeWorkspace();
    writeJson(join(home, ".mini-agent", "config.json"), {
      model: { apiKey: "user-key-secret" },
    });
    writeJson(join(cwd, ".mini-agent.json"), {
      model: { apiKey: "project-key-secret" },
    });

    const config = loadConfig({ cwd, homeDir: home, env: {} });
    expect(config.model.apiKey).toBe("project-key-secret");
    expect(config.model.maxTokens).toBe(8192);
  });

  it("applies env overrides for model and limits", () => {
    const { home, cwd } = makeWorkspace();
    const config = loadConfig({
      cwd,
      homeDir: home,
      env: {
        MINI_AGENT_MODEL: "other-model",
        MINI_AGENT_BASE_URL: "https://example.com/anthropic",
        MINI_AGENT_MAX_TOKENS: "4096",
        MINI_AGENT_MAX_COST_PER_TURN: "0.25",
        MINI_AGENT_MAX_COST_PER_SESSION: "2.5",
        MINI_AGENT_MAX_TOOL_OUTPUT_BYTES: "2048",
      },
    });

    expect(config.model.name).toBe("other-model");
    expect(config.model.baseUrl).toBe("https://example.com/anthropic");
    expect(config.model.maxTokens).toBe(4096);
    expect(config.limits.maxCostPerTurnUsd).toBe(0.25);
    expect(config.limits.maxCostPerSessionUsd).toBe(2.5);
    expect(config.limits.maxToolOutputBytes).toBe(2048);
  });

  it("reports wrong field type with its path", () => {
    const { home, cwd } = makeWorkspace();
    writeJson(join(cwd, ".mini-agent.json"), {
      limits: { maxStepsPerTurn: "many" },
    });

    expect(() => loadConfig({ cwd, homeDir: home, env: {} })).toThrowError(
      /limits\.maxStepsPerTurn/,
    );
  });

  it("reports unknown fields", () => {
    const { home, cwd } = makeWorkspace();
    writeJson(join(cwd, ".mini-agent.json"), {
      limits: { bogus: 1 },
    });

    expect(() => loadConfig({ cwd, homeDir: home, env: {} })).toThrowError(/bogus/);
  });

  it("reports invalid JSON with the file path", () => {
    const { home, cwd } = makeWorkspace();
    const projectPath = join(cwd, ".mini-agent.json");
    writeFileSync(projectPath, "{ invalid", "utf8");

    expect(() => loadConfig({ cwd, homeDir: home, env: {} })).toThrowError(ConfigError);
    expect(() => loadConfig({ cwd, homeDir: home, env: {} })).toThrowError(projectPath);
  });

  it("reports invalid numeric env values", () => {
    const { home, cwd } = makeWorkspace();
    expect(() =>
      loadConfig({ cwd, homeDir: home, env: { MINI_AGENT_MAX_STEPS: "abc" } }),
    ).toThrowError(/MINI_AGENT_MAX_STEPS/);
  });

  it("reports missing default config file", () => {
    const { home, cwd } = makeWorkspace();
    expect(() =>
      loadConfig({
        cwd,
        homeDir: home,
        env: {},
        defaultConfigPath: join(cwd, "missing.json"),
      }),
    ).toThrowError(/Config file not found/);
  });

  it("shipped default config matches the schema", () => {
    const raw = JSON.parse(readFileSync(DEFAULT_CONFIG_PATH, "utf8"));
    const config = loadConfig({
      cwd: tmpdir(),
      homeDir: tmpdir(),
      env: {},
    });
    expect(raw.model.name).toBe(config.model.name);
  });
});

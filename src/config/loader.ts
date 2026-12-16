import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configSchema, type Config } from "./schema.js";

export const DEFAULT_CONFIG_PATH = fileURLToPath(
  new URL("../../config/default.json", import.meta.url),
);

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface LoadConfigOptions {
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  defaultConfigPath?: string;
}

type JsonObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const result: JsonObject = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue;
    }
    const existing = result[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = deepMerge(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function readJsonFile(filePath: string, required: boolean): JsonObject | undefined {
  if (!existsSync(filePath)) {
    if (required) {
      throw new ConfigError(`Config file not found: ${filePath}`);
    }
    return undefined;
  }

  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    throw new ConfigError(
      `Cannot read config file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(
      `Invalid JSON in config file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new ConfigError(`Config file must contain a JSON object: ${filePath}`);
  }
  return parsed;
}

function parseIntegerEnv(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new ConfigError(`Invalid integer for ${name}: ${raw}`);
  }
  return value;
}

function parseNumberEnv(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new ConfigError(`Invalid number for ${name}: ${raw}`);
  }
  return value;
}

function envOverrides(env: NodeJS.ProcessEnv): JsonObject {
  const overrides: JsonObject = {};
  const model: JsonObject = {};
  const limits: JsonObject = {};

  if (env.MINI_AGENT_MODEL) {
    model.name = env.MINI_AGENT_MODEL;
  }
  if (env.MINI_AGENT_BASE_URL) {
    model.baseUrl = env.MINI_AGENT_BASE_URL;
  }
  const maxTokens = parseIntegerEnv(env, "MINI_AGENT_MAX_TOKENS");
  if (maxTokens !== undefined) {
    model.maxTokens = maxTokens;
  }

  const maxSteps = parseIntegerEnv(env, "MINI_AGENT_MAX_STEPS");
  if (maxSteps !== undefined) {
    limits.maxStepsPerTurn = maxSteps;
  }
  const maxCostPerTurn = parseNumberEnv(env, "MINI_AGENT_MAX_COST_PER_TURN");
  if (maxCostPerTurn !== undefined) {
    limits.maxCostPerTurnUsd = maxCostPerTurn;
  }
  const maxCostPerSession = parseNumberEnv(env, "MINI_AGENT_MAX_COST_PER_SESSION");
  if (maxCostPerSession !== undefined) {
    limits.maxCostPerSessionUsd = maxCostPerSession;
  }
  const maxToolOutputBytes = parseIntegerEnv(env, "MINI_AGENT_MAX_TOOL_OUTPUT_BYTES");
  if (maxToolOutputBytes !== undefined) {
    limits.maxToolOutputBytes = maxToolOutputBytes;
  }

  if (Object.keys(model).length > 0) {
    overrides.model = model;
  }
  if (Object.keys(limits).length > 0) {
    overrides.limits = limits;
  }
  return overrides;
}

function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/**
 * Load config with precedence:
 * env > project .mini-agent.json > user ~/.mini-agent/config.json > core config/default.json
 */
export function loadConfig(options: LoadConfigOptions = {}): Config {
  const cwd = options.cwd ?? process.cwd();
  const home = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const defaultPath = options.defaultConfigPath ?? DEFAULT_CONFIG_PATH;

  const defaults = readJsonFile(defaultPath, true);
  if (!defaults) {
    throw new ConfigError(`Config file not found: ${defaultPath}`);
  }
  const userConfig = readJsonFile(join(home, ".mini-agent", "config.json"), false);
  const projectConfig = readJsonFile(join(cwd, ".mini-agent.json"), false);

  let merged = defaults;
  if (userConfig) {
    merged = deepMerge(merged, userConfig);
  }
  if (projectConfig) {
    merged = deepMerge(merged, projectConfig);
  }
  const envLayer = envOverrides(env);
  if (Object.keys(envLayer).length > 0) {
    merged = deepMerge(merged, envLayer);
  }

  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    throw new ConfigError(`Invalid config: ${formatIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

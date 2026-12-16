import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config/index.js";

export function makeTestConfig(mutate?: (config: Config) => void): Config {
  const root = mkdtempSync(join(tmpdir(), "mini-agent-test-"));
  const config = loadConfig({ cwd: root, homeDir: root, env: {} });
  mutate?.(config);
  return config;
}

export function makeTempDir(prefix = "mini-agent-work-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

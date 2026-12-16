import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config, type PermissionSettings } from "../src/config/index.js";
import { PermissionEngine } from "../src/permission/index.js";

/** Tạo config từ default trong thư mục tạm, có thể mutate để test giới hạn. */
export function makeTestConfig(mutate?: (config: Config) => void): Config {
  const root = mkdtempSync(join(tmpdir(), "mini-agent-test-"));
  const config = loadConfig({ cwd: root, homeDir: root, env: {} });
  mutate?.(config);
  return config;
}

/** Tạo thư mục tạm dùng làm workspace cho test. */
export function makeTempDir(prefix = "mini-agent-work-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Tạo PermissionEngine với settings tùy chọn (mặc định theo config core). */
export function makePermissionEngine(
  root: string,
  settings?: PermissionSettings,
): PermissionEngine {
  const config = makeTestConfig();
  return new PermissionEngine(settings ?? config.permissions, { workspaceRoot: root });
}

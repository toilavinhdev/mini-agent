import { homedir } from "node:os";
import { cwd as processCwd, env as processEnv } from "node:process";
import { AgentLoop } from "../agent/loop.js";
import { loadConfig, type Config } from "../config/index.js";
import { createAnthropicClientFromConfig, type ModelClient } from "../model/index.js";
import { PermissionEngine } from "../permission/index.js";
import { ToolExecutor } from "../tools/executor.js";
import { createBashTool } from "../tools/bash.js";
import { createFileTools } from "../tools/files.js";
import { ToolRegistry } from "../tools/registry.js";
import { Workspace } from "../workspace/index.js";
import { renderEvent } from "./render.js";
import { Repl } from "./repl.js";

export interface StartCliOptions {
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  color?: boolean;
  createModel?: (config: Config, env: NodeJS.ProcessEnv) => ModelClient;
}

/**
 * Khởi động CLI: nạp config, dựng workspace/tool/permission/model/loop,
 * nối REPL và chờ tới khi người dùng thoát.
 */
export async function startCli(options: StartCliOptions = {}): Promise<void> {
  const cwd = options.cwd ?? processCwd();
  const env = options.env ?? processEnv;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const color =
    options.color ??
    Boolean(
      "isTTY" in output &&
      (output as NodeJS.WriteStream).isTTY &&
      "isTTY" in input &&
      (input as NodeJS.ReadStream).isTTY,
    );

  // Nạp và validate cấu hình trước khi khởi tạo bất kỳ thành phần nào.
  let config: Config;
  try {
    config = loadConfig({ cwd, homeDir: options.homeDir ?? homedir(), env });
  } catch (error) {
    output.write(
      `Failed to load config: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    throw error;
  }

  const workspace = new Workspace({ root: cwd });

  // Đăng ký toàn bộ tool P0 với giới hạn lấy từ config.
  const registry = new ToolRegistry();
  for (const tool of createFileTools({
    maxGrepMatches: config.limits.maxGrepMatches,
    maxFindResults: config.limits.maxFindResults,
    maxListEntries: config.limits.maxListEntries,
  })) {
    registry.register(tool);
  }
  registry.register(
    createBashTool({
      defaultTimeoutMs: config.limits.bashTimeoutMs,
      maxTimeoutMs: config.limits.bashMaxTimeoutMs,
    }),
  );

  // Permission engine dùng chung cho executor; path rule khớp theo workspace root.
  const permissionEngine = new PermissionEngine(config.permissions, {
    workspaceRoot: workspace.root,
  });

  // Executor cần callback duyệt trong khi REPL được tạo sau loop; dùng holder để nối muộn.
  const replHolder: { current?: Repl } = {};
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: workspace.root,
    maxOutputBytes: config.limits.maxToolOutputBytes,
    permissionEngine,
    requestApproval: async (request) => {
      if (!replHolder.current) {
        return "deny";
      }
      return await replHolder.current.requestPermission(request);
    },
  });

  // Cho phép inject model giả trong test; mặc định dùng adapter Anthropic/DeepSeek.
  const model = options.createModel
    ? options.createModel(config, env)
    : createAnthropicClientFromConfig(config, env);

  const loop = new AgentLoop({
    model,
    registry,
    executor,
    config,
    onEvent: (event) => renderEvent(event, output, color),
  });

  const repl = new Repl({
    input,
    output,
    terminal: color,
    runTurn: (userInput, signal) => loop.runTurn(userInput, signal),
  });
  replHolder.current = repl;

  // Banner ngắn gọn để người dùng biết model và workspace đang dùng.
  output.write(
    `mini-agent — model=${config.model.name} workspace=${workspace.root} (Ctrl+C twice to exit)\n`,
  );
  await repl.start();
}

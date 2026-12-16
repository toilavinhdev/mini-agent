// Khởi động CLI: nạp config, dựng workspace/tool/permission/model/loop/session/logger, nối REPL.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cwd as processCwd, env as processEnv } from "node:process";
import {
  AgentLoop,
  SessionStore,
  TodoStore,
  createTodoTool,
  buildSystemPrompt,
} from "../agent/index.js";
import { loadConfig, type Config } from "../config/index.js";
import { JsonlLogger, noopLogger, type Logger } from "../logging/index.js";
import { createAnthropicClientFromConfig, type ModelClient } from "../model/index.js";
import { PermissionEngine } from "../permission/index.js";
import type { ApprovalDecision, PermissionRequest } from "../permission/index.js";
import { ToolExecutor } from "../tools/executor.js";
import { createBashTool } from "../tools/bash.js";
import { createFileTools } from "../tools/files.js";
import { ToolRegistry } from "../tools/registry.js";
import { CheckpointManager } from "../workspace/checkpoint.js";
import { Workspace } from "../workspace/index.js";
import {
  detectProjectCommands,
  getWorkspaceInfo,
  loadProjectInstructions,
} from "../workspace/info.js";
import { renderEvent } from "./render.js";
import { Repl, type ReplCommand } from "./repl.js";
import { TuiApp } from "./tui/tui.js";

export interface StartCliOptions {
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  color?: boolean;
  /** Bật giao diện TUI tối giản (fallback REPL nếu không phải TTY). */
  tui?: boolean;
  /** Bật plan mode ban đầu: chỉ đọc, chờ duyệt mới cho sửa. */
  planMode?: boolean;
  /** Thư mục lưu session JSONL (mặc định ~/.mini-agent/sessions). */
  sessionDir?: string;
  /** File log JSONL; null để tắt ghi log. */
  logFilePath?: string | null;
  /** Inject logger tùy chỉnh (test). */
  logger?: Logger & { close?: () => Promise<void> };
  createModel?: (config: Config, env: NodeJS.ProcessEnv) => ModelClient;
}

interface LoggerHandle extends Logger {
  close?: () => Promise<void>;
}

// Giao diện tối thiểu mà executor cần cho callback xin phép (Repl và TuiApp đều có).
interface UiController {
  requestPermission(request: PermissionRequest): Promise<ApprovalDecision>;
}

/** Khởi động CLI và chờ tới khi REPL đóng (hoặc lỗi khởi động). */
export async function startCli(options: StartCliOptions = {}): Promise<void> {
  const cwd = options.cwd ?? processCwd();
  const home = options.homeDir ?? homedir();
  const env = options.env ?? processEnv;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const isTty = Boolean(
    "isTTY" in output &&
    (output as NodeJS.WriteStream).isTTY &&
    "isTTY" in input &&
    (input as NodeJS.ReadStream).isTTY,
  );
  const color = options.color ?? isTty;
  const useTui = Boolean(options.tui && isTty);
  if (options.tui && !isTty) {
    output.write("TUI requires a TTY; falling back to REPL.\n");
  }

  // Logger JSONL mặc định nằm trong ~/.mini-agent/logs; tự redaction mọi dòng ghi.
  let logger: LoggerHandle;
  if (options.logger) {
    logger = options.logger;
  } else if (options.logFilePath === null) {
    logger = noopLogger;
  } else {
    const logPath =
      options.logFilePath ??
      join(home, ".mini-agent", "logs", `agent-${new Date().toISOString().slice(0, 10)}.jsonl`);
    logger = new JsonlLogger({ filePath: logPath, env });
  }

  try {
    // Nạp và validate cấu hình trước khi khởi tạo bất kỳ thành phần nào.
    let config: Config;
    try {
      config = loadConfig({ cwd, homeDir: home, env });
    } catch (error) {
      output.write(
        `Failed to load config: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      throw error;
    }

    const workspace = new Workspace({ root: cwd });

    // Thu thập thông tin workspace + chỉ dẫn dự án + lệnh verify để đưa vào system prompt.
    const workspaceInfo = getWorkspaceInfo(workspace.root);
    const systemPrompt = buildSystemPrompt({
      workspaceInfo,
      instructions: loadProjectInstructions(workspace.root),
      commands: detectProjectCommands(workspace.root),
    });

    // Đăng ký toàn bộ tool P0 + tool todo với giới hạn lấy từ config.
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
    const todoStore = new TodoStore();
    registry.register(createTodoTool(todoStore));

    // Permission engine dùng chung cho executor; path rule khớp theo workspace root.
    const permissionEngine = new PermissionEngine(config.permissions, {
      workspaceRoot: workspace.root,
      readOnly: options.planMode ?? false,
    });
    const checkpoint = new CheckpointManager();

    // Executor cần callback duyệt trong khi UI được tạo sau loop; dùng holder để nối muộn.
    const uiHolder: { current?: UiController } = {};
    const executor = new ToolExecutor({
      registry,
      workspaceRoot: workspace.root,
      maxOutputBytes: config.limits.maxToolOutputBytes,
      permissionEngine,
      checkpoint,
      requestApproval: async (request) => {
        if (!uiHolder.current) {
          return "deny";
        }
        logger.info("permission_request", { request });
        const decision = await uiHolder.current.requestPermission(request);
        logger.info("permission_decision", { tool: request.tool, decision });
        return decision;
      },
    });

    // Cho phép inject model giả trong test; mặc định dùng adapter Anthropic/DeepSeek.
    const model = options.createModel
      ? options.createModel(config, env)
      : createAnthropicClientFromConfig(config, env);

    // TUI instance được gán sau khi tạo loop/commands; event sẽ được route vào TUI nếu có.
    let tuiApp: TuiApp | undefined;
    const loop = new AgentLoop({
      model,
      registry,
      executor,
      config,
      systemPrompt,
      checkpoint,
      onEvent: (event) => {
        if (tuiApp) {
          tuiApp.handleEvent(event);
        } else {
          renderEvent(event, output, color);
        }
        logger.info("agent_event", { event });
      },
    });

    const sessionStore = new SessionStore(
      options.sessionDir ?? join(home, ".mini-agent", "sessions"),
    );
    let currentSession = sessionStore.createSession({
      cwd: workspace.root,
      model: config.model.name,
    });

    /** Lưu session hiện tại (messages + model + cwd) ra JSONL. */
    const saveCurrentSession = async (): Promise<void> => {
      currentSession.messages = loop.getMessages();
      currentSession.meta.model = config.model.name;
      currentSession.meta.cwd = workspace.root;
      await sessionStore.save(currentSession);
    };

    /** Ghi một dòng thông báo: vào viewport TUI nếu đang ở TUI, còn lại ghi ra output. */
    const print = (text: string): void => {
      if (tuiApp) {
        tuiApp.appendLines(text.split("\n"));
      } else {
        output.write(`${text}\n`);
      }
    };

    // Các lệnh mở rộng của REPL (V1): clear, summarize, model, cost, add, todo, plan, rollback, session.
    const commands: ReplCommand[] = [
      {
        name: "clear",
        description: "Clear conversation context",
        /** Xử lý lệnh /clear. */
        run() {
          loop.clearContext();
          print("Context cleared.");
        },
      },
      {
        name: "summarize",
        description: "Compact context and summarize",
        /** Xử lý lệnh /summarize. */
        async run() {
          const result = await loop.compactContext(true);
          print(
            `Context: ${result.tokensBefore} -> ${result.tokensAfter} tokens, dropped tools: ${result.droppedToolResults}, summarized: ${result.summarized}`,
          );
          if (result.summary) {
            print(result.summary);
          }
        },
      },
      {
        name: "model",
        description: "Show or set model name: /model [name]",
        /** Xử lý lệnh /model. */
        run(args) {
          const name = args.trim();
          if (!name) {
            print(`Current model: ${config.model.name}`);
            return;
          }
          config.model.name = name;
          currentSession.meta.model = name;
          print(`Model set to ${name}.`);
        },
      },
      {
        name: "cost",
        description: "Show token usage, cost and context usage",
        /** Xử lý lệnh /cost. */
        run() {
          const session = loop.sessionUsage;
          const context = loop.getContextUsage();
          print(
            `Tokens: ${session.inputTokens} in / ${session.outputTokens} out | cost=$${session.costUsd.toFixed(6)} | context=${context.estimatedTokens}/${context.maxTokens} tokens (${context.messageCount} messages)`,
          );
        },
      },
      {
        name: "add",
        description: "Add a workspace file to context: /add <path>",
        /** Xử lý lệnh /add. */
        async run(args) {
          const inputPath = args.trim();
          if (!inputPath) {
            print("Usage: /add <path>");
            return;
          }
          const target = workspace.resolve(inputPath);
          const content = await readFile(target.absolute, "utf8");
          const clipped =
            Buffer.byteLength(content, "utf8") > config.limits.maxToolOutputBytes
              ? `${Buffer.from(content, "utf8")
                  .subarray(0, config.limits.maxToolOutputBytes)
                  .toString("utf8")}\n[file truncated]`
              : content;
          loop.addContext(`File ${target.relative}:\n${clipped}`);
          print(
            `Added ${target.relative} to context (${Buffer.byteLength(content, "utf8")} bytes).`,
          );
        },
      },
      {
        name: "todos",
        description: "Show current todo list",
        /** Xử lý lệnh /todos. */
        run() {
          print(todoStore.render());
        },
      },
      {
        name: "plan",
        description: "Toggle plan mode (read-only): /plan [on|off]",
        /** Xử lý lệnh /plan. */
        run(args) {
          const mode = args.trim().toLowerCase();
          if (mode === "on") {
            permissionEngine.setReadOnly(true);
          } else if (mode === "off") {
            permissionEngine.setReadOnly(false);
          } else if (mode) {
            print("Usage: /plan [on|off]");
            return;
          }
          print(
            permissionEngine.isReadOnly
              ? "Plan mode: ON (read-only; use /plan off to allow changes)."
              : "Plan mode: OFF.",
          );
        },
      },
      {
        name: "rollback",
        description: "Rollback files written/edited in the last turn",
        /** Xử lý lệnh /rollback. */
        run() {
          if (!checkpoint.hasRollback()) {
            print("Nothing to rollback.");
            return;
          }
          const result = checkpoint.rollbackLast();
          const paths = result.restored.map((absolutePath) => workspace.relativePath(absolutePath));
          print(`Rolled back ${paths.length} file(s): ${paths.join(", ")}`);
        },
      },
      {
        name: "save",
        description: "Save current session",
        /** Xử lý lệnh /save. */
        async run() {
          await saveCurrentSession();
          print(`Saved session ${currentSession.meta.id} (${currentSession.filePath})`);
        },
      },
      {
        name: "sessions",
        description: "List saved sessions",
        /** Xử lý lệnh /sessions. */
        async run() {
          const sessions = await sessionStore.list();
          if (sessions.length === 0) {
            print("(no sessions)");
            return;
          }
          for (const session of sessions.slice(0, 20)) {
            print(
              `- ${session.id} | ${session.updatedAt.slice(0, 19)} | ${session.title ?? "(untitled)"}`,
            );
          }
        },
      },
      {
        name: "open",
        description: "Open a saved session: /open <id>",
        /** Xử lý lệnh /open. */
        async run(args) {
          const id = args.trim();
          if (!id) {
            print("Usage: /open <id>");
            return;
          }
          const session = await sessionStore.load(id);
          currentSession = session;
          loop.replaceMessages(session.messages);
          if (session.meta.model) {
            config.model.name = session.meta.model;
          }
          print(`Opened session ${session.meta.id} (${session.messages.length} messages).`);
        },
      },
      {
        name: "branch",
        description: "Branch a session: /branch [session-id]",
        /** Xử lý lệnh /branch. */
        async run(args) {
          const sourceId = args.trim();
          let branched;
          if (sourceId) {
            branched = await sessionStore.branch(sourceId);
          } else {
            currentSession.messages = loop.getMessages();
            await saveCurrentSession();
            branched = await sessionStore.branch(currentSession);
          }
          currentSession = branched;
          loop.replaceMessages(branched.messages);
          print(
            `Branched to session ${branched.meta.id} (parent: ${branched.meta.parentId ?? "none"}).`,
          );
        },
      },
    ];

    // Wrapper chạy turn: tự lưu session sau mỗi turn để không mất hội thoại.
    const runTurn = async (userInput: string, signal: AbortSignal) => {
      const result = await loop.runTurn(userInput, signal);
      await saveCurrentSession();
      return result;
    };

    logger.info("startup", {
      model: config.model.name,
      baseUrl: config.model.baseUrl,
      workspace: workspace.root,
      sessionId: currentSession.meta.id,
      planMode: permissionEngine.isReadOnly,
      ui: useTui ? "tui" : "repl",
    });

    try {
      if (useTui) {
        // TUI tối giản: header lấy số liệu động từ loop/permission/config.
        tuiApp = new TuiApp({
          input,
          output,
          commands,
          runTurn,
          color,
          getHeader: () => ({
            model: config.model.name,
            workspace: workspace.root,
            git: workspaceInfo.vcs
              ? { branch: workspaceInfo.vcs.branch, dirty: workspaceInfo.vcs.dirty }
              : null,
            planMode: permissionEngine.isReadOnly,
            costUsd: loop.sessionUsage.costUsd,
            contextTokens: loop.getContextUsage().estimatedTokens,
            maxContextTokens: config.limits.maxTokensContext,
          }),
        });
        uiHolder.current = tuiApp;
        await tuiApp.start();
      } else {
        const repl = new Repl({
          input,
          output,
          terminal: color,
          commands,
          runTurn,
        });
        uiHolder.current = repl;
        // Banner ngắn gọn để người dùng biết model và workspace đang dùng.
        output.write(
          `mini-agent — model=${config.model.name} workspace=${workspace.root} (Ctrl+C twice to exit)\n`,
        );
        await repl.start();
      }
    } finally {
      if (loop.getMessages().length > 0) {
        await saveCurrentSession();
      }
      await logger.close?.();
    }
  } catch (error) {
    await logger.close?.();
    throw error;
  }
}

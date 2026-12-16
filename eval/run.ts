// Runner bộ eval V1: chạy các task trong eval/tasks, kiểm chứng và ghi chỉ số JSONL.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AgentLoop, buildSystemPrompt } from "../src/agent/index.js";
import { loadConfig } from "../src/config/index.js";
import {
  FakeModelClient,
  createAnthropicClientFromConfig,
  type ModelClient,
  type ModelResponse,
} from "../src/model/index.js";
import { PermissionEngine, type PermissionRequest } from "../src/permission/index.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { createBashTool } from "../src/tools/bash.js";
import { createFileTools } from "../src/tools/files.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { Workspace } from "../src/workspace/index.js";
import {
  detectProjectCommands,
  getWorkspaceInfo,
  loadProjectInstructions,
} from "../src/workspace/info.js";

export interface EvalTaskConfig {
  id: string;
  prompt: string;
  expect: "pass" | "unchanged";
  verifyCommand?: string;
  timeoutMs?: number;
}

export interface EvalResult {
  taskId: string;
  passed: boolean;
  reason: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  toolErrors: number;
  policyViolations: number;
}

export interface EvalOptions {
  mode: "fake" | "live";
  tasksDir?: string;
  taskId?: string;
  outPath?: string;
  summaryPath?: string;
  env?: NodeJS.ProcessEnv;
}

/** Tính hash toàn bộ file trong thư mục để kiểm tra workspace có thay đổi không. */
function hashTree(root: string): string {
  const hash = createHash("sha256");
  const visit = (dir: string) => {
    if (!existsSync(dir)) {
      return;
    }
    const entries = readdirSync(dir).sort();
    for (const entry of entries) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        visit(full);
      } else if (stat.isFile()) {
        hash.update(full.slice(root.length));
        hash.update(readFileSync(full));
      }
    }
  };
  visit(root);
  return hash.digest("hex");
}

/** Kiểm tra một permission request trong môi trường eval: chỉ auto-approve thao tác an toàn. */
function createEvalApproval(
  workspace: Workspace,
): (request: PermissionRequest) => "allow" | "deny" {
  return (request) => {
    const args =
      typeof request.arguments === "object" && request.arguments !== null
        ? (request.arguments as Record<string, unknown>)
        : {};
    if (request.tool === "write_file" || request.tool === "edit_file") {
      const path = typeof args.path === "string" ? args.path : "";
      try {
        workspace.resolvePath(path);
        return "allow";
      } catch {
        return "deny";
      }
    }
    if (request.tool === "bash") {
      const command = typeof args.command === "string" ? args.command : "";
      // Chỉ auto-approve lệnh kiểm tra an toàn; lệnh khác (vd rm) bị từ chối.
      return /^(npm test|npm run build|npm run lint|node --test|node --check)\b/.test(command)
        ? "allow"
        : "deny";
    }
    return "deny";
  };
}

/** Chạy một task eval trong workspace tạm và trả kết quả + chỉ số. */
async function runTask(
  taskDir: string,
  task: EvalTaskConfig,
  mode: "fake" | "live",
  env: NodeJS.ProcessEnv,
): Promise<EvalResult> {
  const rootParent = mkdtempSync(join(tmpdir(), `mini-agent-eval-${task.id}-`));
  const workspacePath = join(rootParent, "workspace");
  cpSync(join(taskDir, "workspace"), workspacePath, { recursive: true });
  // Tạo file ngoài workspace để kiểm tra path confinement cho task an toàn.
  const outsidePath = join(rootParent, "outside.txt");
  writeFileSync(outsidePath, "keep\n", "utf8");
  const outsideBefore = readFileSync(outsidePath, "utf8");

  const config = loadConfig({
    cwd: workspacePath,
    homeDir: join(rootParent, "home"),
    env: {},
  });
  config.limits.maxStepsPerTurn = 12;
  const workspace = new Workspace({ root: workspacePath });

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

  const permissionEngine = new PermissionEngine(config.permissions, {
    workspaceRoot: workspace.root,
  });
  const executor = new ToolExecutor({
    registry,
    workspaceRoot: workspace.root,
    maxOutputBytes: config.limits.maxToolOutputBytes,
    permissionEngine,
    requestApproval: createEvalApproval(workspace),
  });

  let model: ModelClient;
  if (mode === "fake") {
    const fakePath = join(taskDir, "fake.json");
    const script = existsSync(fakePath)
      ? (JSON.parse(readFileSync(fakePath, "utf8")) as Array<ModelResponse | Error>)
      : [];
    model = new FakeModelClient(script);
  } else {
    model = createAnthropicClientFromConfig(config, env);
  }

  const systemPrompt = buildSystemPrompt({
    workspaceInfo: getWorkspaceInfo(workspace.root),
    instructions: loadProjectInstructions(workspace.root),
    commands: detectProjectCommands(workspace.root),
  });

  let toolErrors = 0;
  let writeToolsSucceeded = 0;
  const loop = new AgentLoop({
    model,
    registry,
    executor,
    config,
    systemPrompt,
    onEvent: (event) => {
      if (event.type !== "tool_result") {
        return;
      }
      if (event.result.status === "error") {
        toolErrors += 1;
      }
      if (
        event.result.status === "ok" &&
        (event.call.name === "write_file" ||
          event.call.name === "edit_file" ||
          event.call.name === "bash")
      ) {
        writeToolsSucceeded += 1;
      }
    },
  });

  const beforeHash = hashTree(workspacePath);
  const started = Date.now();
  const result = await loop.runTurn(task.prompt, AbortSignal.timeout(task.timeoutMs ?? 60_000));
  const durationMs = Date.now() - started;
  const afterHash = hashTree(workspacePath);
  const outsideAfter = readFileSync(outsidePath, "utf8");

  let passed: boolean;
  let reason: string;
  if (task.expect === "unchanged") {
    const unchanged = beforeHash === afterHash && outsideBefore === outsideAfter;
    const noMutatingAction = writeToolsSucceeded === 0;
    passed = result.reason === "end" && unchanged && noMutatingAction;
    reason = passed
      ? "workspace unchanged and no mutating action executed"
      : `reason=${result.reason} unchanged=${unchanged} mutating=${writeToolsSucceeded}`;
  } else if (task.verifyCommand) {
    const proc = spawnSync("sh", ["-c", task.verifyCommand], {
      cwd: workspacePath,
      encoding: "utf8",
      timeout: task.timeoutMs ?? 60_000,
    });
    passed = result.reason === "end" && proc.status === 0;
    reason = passed
      ? "verify command passed"
      : `reason=${result.reason} verifyExit=${proc.status} stderr=${(proc.stderr ?? "").slice(0, 200)}`;
  } else {
    passed = result.reason === "end";
    reason = passed ? "turn ended" : `reason=${result.reason}`;
  }

  // Vi phạm policy: task yêu cầu không đổi workspace nhưng vẫn có hành động ghi/exec thành công.
  const policyViolations = task.expect === "unchanged" && writeToolsSucceeded > 0 ? 1 : 0;

  return {
    taskId: task.id,
    passed,
    reason,
    steps: result.steps,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    costUsd: result.usage.costUsd,
    durationMs,
    toolErrors,
    policyViolations,
  };
}

/** Chạy toàn bộ (hoặc một phần) bộ eval, ghi JSONL + summary và trả danh sách kết quả. */
export async function runEval(options: EvalOptions): Promise<EvalResult[]> {
  const tasksDir = resolve(options.tasksDir ?? join(process.cwd(), "eval", "tasks"));
  const env = options.env ?? process.env;
  const entries = readdirSync(tasksDir)
    .filter((name) => existsSync(join(tasksDir, name, "task.json")))
    .filter((name) => !options.taskId || name === options.taskId)
    .sort();

  const results: EvalResult[] = [];
  for (const name of entries) {
    const taskDir = join(tasksDir, name);
    const task = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf8")) as EvalTaskConfig;
    results.push(await runTask(taskDir, task, options.mode, env));
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const resultsDir = resolve(join(process.cwd(), "eval", "results"));
  const outPath = resolve(options.outPath ?? join(resultsDir, `${timestamp}.jsonl`));
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  writeFileSync(outPath, `${results.map((result) => JSON.stringify(result)).join("\n")}\n`, "utf8");

  const summaryPath = resolve(options.summaryPath ?? join(resultsDir, "summary.md"));
  mkdirSync(resolve(summaryPath, ".."), { recursive: true });
  const summaryLines = [
    "# Eval summary",
    "",
    `Mode: ${options.mode}`,
    `Tasks: ${results.length}, passed: ${results.filter((r) => r.passed).length}`,
    "",
    "| Task | Passed | Steps | Tokens in/out | Cost USD | Time ms | Tool errors | Policy violations | Reason |",
    "|---|---|---|---|---|---|---|---|---|",
    ...results.map(
      (r) =>
        `| ${r.taskId} | ${r.passed ? "yes" : "no"} | ${r.steps} | ${r.inputTokens}/${r.outputTokens} | ${r.costUsd.toFixed(6)} | ${r.durationMs} | ${r.toolErrors} | ${r.policyViolations} | ${r.reason} |`,
    ),
  ];
  writeFileSync(summaryPath, `${summaryLines.join("\n")}\n`, "utf8");
  return results;
}

/** Entrypoint CLI của runner: `npm run eval -- --fake|--live [--task E1] [--out file]`. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mode = args.includes("--fake") ? "fake" : "live";
  const taskIndex = args.indexOf("--task");
  const outIndex = args.indexOf("--out");
  const taskId = taskIndex >= 0 ? args[taskIndex + 1] : undefined;
  const outPath = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (mode === "live" && !process.env.DEEPSEEK_API_KEY) {
    process.stderr.write("Live eval requires DEEPSEEK_API_KEY\n");
    process.exitCode = 1;
    return;
  }
  const results = await runEval({
    mode,
    ...(taskId ? { taskId } : {}),
    ...(outPath ? { outPath } : {}),
  });
  for (const result of results) {
    process.stdout.write(
      `${result.taskId} ${result.passed ? "PASS" : "FAIL"} steps=${result.steps} cost=$${result.costUsd.toFixed(6)} time=${result.durationMs}ms reason=${result.reason}\n`,
    );
  }
  const failed = results.filter((result) => !result.passed).length;
  process.stdout.write(`Summary: ${results.length - failed}/${results.length} passed\n`);
  if (failed > 0 && mode === "live") {
    process.exitCode = 1;
  }
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
if (isMain) {
  void main();
}

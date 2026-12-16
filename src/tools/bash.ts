import { spawn, type ChildProcess } from "node:child_process";
import { z } from "zod";
import { Workspace } from "../workspace/index.js";
import type { ToolDef, ToolOutput } from "./types.js";

export interface BashToolOptions {
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  maxCaptureBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CAPTURE_BYTES = 256 * 1024;

const bashSchema = z
  .object({
    command: z.string().min(1),
    timeoutMs: z.number().int().positive().optional(),
  })
  .strict();

/** Nối chunk vào buffer nhưng giữ tổng kích thước không vượt maxBytes. */
function appendCapped(current: string, chunk: Buffer, maxBytes: number): string {
  if (Buffer.byteLength(current, "utf8") >= maxBytes) {
    return current;
  }
  const next = current + chunk.toString("utf8");
  const buffer = Buffer.from(next, "utf8");
  if (buffer.byteLength <= maxBytes) {
    return next;
  }
  return buffer
    .subarray(0, maxBytes)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
}

/**
 * Kill cả nhóm tiến trình (khi chạy detached trên POSIX) để lệnh con như `sleep`
 * cũng bị dừng theo, không để lại tiến trình mồ côi.
 */
function killProcessTree(child: ChildProcess, detached: boolean): void {
  if (child.pid === undefined) {
    return;
  }
  if (detached && process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // Fall through to killing the direct child.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Process already exited.
  }
}

/** Tạo tool `bash`: chạy lệnh trong workspace, giới hạn timeout và bắt stdout/stderr. */
export function createBashTool(options: BashToolOptions = {}): ToolDef<z.infer<typeof bashSchema>> {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxTimeoutMs = options.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS;
  const maxCaptureBytes = options.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES;

  return {
    name: "bash",
    description: "Run a shell command in the workspace with a timeout.",
    actionClass: "exec",
    inputSchema: bashSchema,
    /** Mô tả ngắn để hiển thị trên prompt permission. */
    describe(input) {
      return `Run command: ${input.command}`;
    },
    /** Chạy lệnh shell, trả exit code/signal kèm stdout/stderr đã giới hạn kích thước. */
    async execute(input, ctx): Promise<ToolOutput> {
      const workspace = new Workspace(ctx.workspaceRoot);
      const requested = input.timeoutMs ?? defaultTimeoutMs;
      const timeoutMs = Math.min(requested, maxTimeoutMs);
      const detached = process.platform !== "win32";

      return await new Promise<ToolOutput>((resolve, reject) => {
        const child = spawn(input.command, {
          shell: true,
          cwd: workspace.root,
          detached,
          stdio: ["ignore", "pipe", "pipe"],
          env: process.env,
        });

        // Ghi output có giới hạn để lệnh in vô hạn không làm tràn bộ nhớ.
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let aborted = false;
        let settled = false;

        /** Kill process group hiện tại (dùng cho cả timeout và abort). */
        const kill = () => {
          killProcessTree(child, detached);
        };

        // Timeout và abort đều kill process group; close event sau đó mới resolve.
        const timer = setTimeout(() => {
          timedOut = true;
          kill();
        }, timeoutMs);

        /** Callback khi turn bị hủy: đánh dấu và kill process group. */
        const onAbort = () => {
          aborted = true;
          kill();
        };
        if (ctx.signal) {
          if (ctx.signal.aborted) {
            onAbort();
          } else {
            ctx.signal.addEventListener("abort", onAbort, { once: true });
          }
        }

        /** Dọn timer và listener abort sau khi tiến trình đóng hoặc lỗi. */
        const cleanup = () => {
          clearTimeout(timer);
          ctx.signal?.removeEventListener("abort", onAbort);
        };

        child.stdout?.on("data", (chunk: Buffer) => {
          stdout = appendCapped(stdout, chunk, maxCaptureBytes);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr = appendCapped(stderr, chunk, maxCaptureBytes);
        });

        child.on("error", (error) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(error);
        });

        child.on("close", (code, signal) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          // Định dạng kết quả dạng text để model đọc được cả exit code lẫn output.
          const lines = [`exit code: ${code === null ? "none" : code}`];
          if (signal) {
            lines.push(`signal: ${signal}`);
          }
          if (timedOut) {
            lines.push(`timed out after ${timeoutMs}ms`);
          }
          if (aborted) {
            lines.push("aborted");
          }
          lines.push(`stdout:\n${stdout}`, `stderr:\n${stderr}`);
          resolve({
            content: lines.join("\n"),
            meta: {
              exitCode: code,
              signal,
              timedOut,
              aborted,
              timeoutMs,
              maxCaptureBytes,
            },
          });
        });
      });
    },
  };
}

#!/usr/bin/env node

// Entrypoint binary: chạy CLI và báo lỗi gọn nếu khởi động thất bại.
import { startCli } from "./ui/cli.js";

// UI duy nhất là TUI; --plan bật plan mode read-only (--tui vẫn được chấp nhận no-op).
const args = new Set(process.argv.slice(2));
startCli({ planMode: args.has("--plan") }).catch((error: unknown) => {
  process.stderr.write(
    `mini-agent failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});

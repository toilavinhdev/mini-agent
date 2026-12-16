#!/usr/bin/env node

// Entrypoint binary: chạy CLI và báo lỗi gọn nếu khởi động thất bại.
import { startCli } from "./ui/cli.js";

// Parse flag CLI tối giản: --tui (giao diện tối giản), --plan (plan mode read-only).
const args = new Set(process.argv.slice(2));
startCli({ tui: args.has("--tui"), planMode: args.has("--plan") }).catch((error: unknown) => {
  process.stderr.write(
    `mini-agent failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});

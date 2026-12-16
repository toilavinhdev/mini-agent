#!/usr/bin/env node

import { startCli } from "./ui/cli.js";

startCli().catch((error: unknown) => {
  process.stderr.write(
    `mini-agent failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});

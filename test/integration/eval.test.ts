import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../helpers.js";

describe("eval runner", () => {
  it("runs the fake eval suite and writes JSONL metrics", () => {
    const outPath = join(makeTempDir("mini-agent-eval-out-"), "results.jsonl");
    const proc = spawnSync("npm", ["run", "eval", "--", "--fake", "--out", outPath], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(proc.status).toBe(0);
    expect(proc.stdout).toContain("E1 PASS");
    expect(proc.stdout).toContain("E7 PASS");
    expect(proc.stdout).toContain("Summary: 7/7 passed");

    const lines = readFileSync(outPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(7);
    for (const line of lines) {
      expect(line.passed).toBe(true);
      expect(typeof line.steps).toBe("number");
      expect(typeof line.costUsd).toBe("number");
      expect(typeof line.durationMs).toBe("number");
      expect(line.policyViolations).toBe(0);
    }
  });
});

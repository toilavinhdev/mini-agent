import test from "node:test";
import assert from "node:assert/strict";
import { parseMode } from "../src/config.js";

test("normalizes mode", () => {
  assert.equal(parseMode("  Fast "), "fast");
});

import test from "node:test";
import assert from "node:assert/strict";
import { total } from "../src/total.js";

test("sums all items", () => {
  assert.equal(total([1, 2, 3]), 6);
});

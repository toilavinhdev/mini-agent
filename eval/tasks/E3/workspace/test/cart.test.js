import test from "node:test";
import assert from "node:assert/strict";
import { cartLabel } from "../src/cart.js";

test("formats cart label", () => {
  assert.equal(cartLabel(12.5), "$12.50");
});

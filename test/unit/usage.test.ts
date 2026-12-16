import { describe, expect, it } from "vitest";
import { calculateCost, UsageTracker } from "../../src/agent/usage.js";

describe("usage and cost", () => {
  it("calculates cost from per-million pricing", () => {
    const cost = calculateCost(
      { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      { inputPerMillionUsd: 0.27, outputPerMillionUsd: 1.1 },
    );
    expect(cost).toBeCloseTo(1.37, 10);
  });

  it("tracks turn usage separately and accumulates session usage", () => {
    const tracker = new UsageTracker({ inputPerMillionUsd: 1, outputPerMillionUsd: 2 });
    tracker.startTurn();
    tracker.record({ inputTokens: 1_000_000, outputTokens: 500_000 });
    expect(tracker.turnUsage()).toEqual({
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      costUsd: 2,
    });

    tracker.startTurn();
    expect(tracker.turnUsage()).toEqual({ inputTokens: 0, outputTokens: 0, costUsd: 0 });
    tracker.record({ inputTokens: 500_000, outputTokens: 1_000_000 });
    expect(tracker.turnUsage().costUsd).toBeCloseTo(2.5, 10);
    expect(tracker.sessionUsage()).toEqual({
      inputTokens: 1_500_000,
      outputTokens: 1_500_000,
      costUsd: 4.5,
    });
  });
});

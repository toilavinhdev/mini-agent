import type { TokenUsage } from "../model/types.js";

export type Pricing = {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
};

export type UsageTotals = {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
};

export function calculateCost(usage: TokenUsage, pricing: Pricing): number {
  return (
    (usage.inputTokens * pricing.inputPerMillionUsd) / 1_000_000 +
    (usage.outputTokens * pricing.outputPerMillionUsd) / 1_000_000
  );
}

function emptyTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

export class UsageTracker {
  private readonly pricing: Pricing;
  private turn: UsageTotals = emptyTotals();
  private session: UsageTotals = emptyTotals();

  constructor(pricing: Pricing) {
    this.pricing = pricing;
  }

  startTurn(): void {
    this.turn = emptyTotals();
  }

  record(usage: TokenUsage): { turn: UsageTotals; session: UsageTotals } {
    const costUsd = calculateCost(usage, this.pricing);
    this.turn.inputTokens += usage.inputTokens;
    this.turn.outputTokens += usage.outputTokens;
    this.turn.costUsd += costUsd;
    this.session.inputTokens += usage.inputTokens;
    this.session.outputTokens += usage.outputTokens;
    this.session.costUsd += costUsd;
    return { turn: this.turnUsage(), session: this.sessionUsage() };
  }

  turnUsage(): UsageTotals {
    return { ...this.turn };
  }

  sessionUsage(): UsageTotals {
    return { ...this.session };
  }
}

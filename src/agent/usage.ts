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

/** Tính chi phí USD từ token usage và bảng giá theo triệu token. */
export function calculateCost(usage: TokenUsage, pricing: Pricing): number {
  return (
    (usage.inputTokens * pricing.inputPerMillionUsd) / 1_000_000 +
    (usage.outputTokens * pricing.outputPerMillionUsd) / 1_000_000
  );
}

/** Tạo bộ đếm usage rỗng. */
function emptyTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

/** Theo dõi usage/cost theo từng turn và cộng dồn theo cả phiên. */
export class UsageTracker {
  private readonly pricing: Pricing;
  private turn: UsageTotals = emptyTotals();
  private session: UsageTotals = emptyTotals();

  /** Khởi tạo tracker với bảng giá cố định của model. */
  constructor(pricing: Pricing) {
    this.pricing = pricing;
  }

  /** Reset bộ đếm của turn mới; bộ đếm phiên vẫn giữ nguyên. */
  startTurn(): void {
    this.turn = emptyTotals();
  }

  /** Cộng usage vào cả turn và phiên, trả bản sao số liệu sau khi cộng. */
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

  /** Trả bản sao usage của turn hiện tại. */
  turnUsage(): UsageTotals {
    return { ...this.turn };
  }

  /** Trả bản sao usage cộng dồn của cả phiên. */
  sessionUsage(): UsageTotals {
    return { ...this.session };
  }
}

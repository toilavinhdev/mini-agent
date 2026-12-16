// Helper retry dùng chung cho lời gọi model: phân loại lỗi tạm thời và sleep có abort.
import { ModelError } from "./types.js";

const RETRYABLE_KINDS = new Set<ModelError["kind"]>([
  "network",
  "rate_limit",
  "overloaded",
  "truncated",
]);

/** Cho biết lỗi provider có nên thử lại không (mạng, quá tải, rate limit, bị cắt). */
export function isRetryableModelError(error: unknown): error is ModelError {
  return error instanceof ModelError && RETRYABLE_KINDS.has(error.kind);
}

/** Tính delay exponential backoff có giới hạn trần; không jitter để test ổn định. */
export function backoffDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const raw = baseDelayMs * 2 ** attempt;
  return Math.min(raw, maxDelayMs);
}

/** Sleep nhưng có thể bị abort giữa chừng bằng AbortSignal. */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    /** Hủy timer khi turn bị abort. */
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

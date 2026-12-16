import type { ModelClient, ModelRequest, ModelResponse } from "./types.js";

export type FakeScriptEntry =
  | ModelResponse
  | Error
  | ((req: ModelRequest, signal?: AbortSignal) => ModelResponse | Promise<ModelResponse>);

/**
 * Model giả lập theo script cố định dùng cho test và integration test:
 * mỗi lần gọi lấy một entry (response, Error hoặc hàm async) và ghi lại request.
 */
export class FakeModelClient implements ModelClient {
  readonly requests: ModelRequest[] = [];
  private readonly script: FakeScriptEntry[];

  /** Nhận bản sao script để test có thể kiểm tra `remaining` sau khi chạy. */
  constructor(script: FakeScriptEntry[]) {
    this.script = [...script];
  }

  get remaining(): number {
    return this.script.length;
  }

  /** Trả entry kế tiếp trong script; nếu đã aborted thì ném AbortError như provider thật. */
  async complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
    this.requests.push(req);
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const next = this.script.shift();
    if (next === undefined) {
      throw new Error("FakeModelClient script exhausted");
    }
    if (next instanceof Error) {
      throw next;
    }
    if (typeof next === "function") {
      return await next(req, signal);
    }
    return next;
  }
}

import type { ModelClient, ModelEvent, ModelRequest, ModelResponse } from "./types.js";

export type FakeScriptEntry =
  | ModelResponse
  | Error
  | ((req: ModelRequest, signal?: AbortSignal) => ModelResponse | Promise<ModelResponse>);

// Tùy chọn bật stream giả lập cho FakeModelClient.
export interface FakeModelOptions {
  /** Bật stream(): text được chia nhỏ thành các delta để test ghép stream. */
  streaming?: boolean;
  /** Kích thước mỗi chunk text khi streaming (mặc định 4 ký tự). */
  chunkSize?: number;
}

/**
 * Model giả lập theo script cố định dùng cho test và integration test:
 * mỗi lần gọi lấy một entry (response, Error hoặc hàm async) và ghi lại request.
 */
export class FakeModelClient implements ModelClient {
  readonly requests: ModelRequest[] = [];
  private readonly script: FakeScriptEntry[];
  private readonly chunkSize: number;
  stream?: ModelClient["stream"];

  /** Nhận bản sao script để test có thể kiểm tra `remaining` sau khi chạy. */
  constructor(script: FakeScriptEntry[], options: FakeModelOptions = {}) {
    this.script = [...script];
    this.chunkSize = options.chunkSize ?? 4;
    if (options.streaming) {
      this.stream = (req, signal) => this.streamResponse(req, signal);
    }
  }

  /** Lấy entry kế tiếp trong script, dùng chung cho complete và stream. */
  private async nextResponse(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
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

  /** Async generator giả lập stream: chia text thành delta rồi phát done. */
  private async *streamResponse(
    req: ModelRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ModelEvent> {
    const response = await this.nextResponse(req, signal);
    const text = response.text;
    for (let index = 0; index < text.length; index += this.chunkSize) {
      const chunk = text.slice(index, index + this.chunkSize);
      if (chunk.length > 0) {
        yield { type: "text_delta", text: chunk };
      }
    }
    yield { type: "done", response };
  }

  get remaining(): number {
    return this.script.length;
  }

  /** Trả entry kế tiếp trong script; nếu đã aborted thì ném AbortError như provider thật. */
  /** Trả entry kế tiếp trong script cho complete(). */
  async complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse> {
    return await this.nextResponse(req, signal);
  }
}

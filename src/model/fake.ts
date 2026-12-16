import type { ModelClient, ModelRequest, ModelResponse } from "./types.js";

export type FakeScriptEntry =
  | ModelResponse
  | Error
  | ((req: ModelRequest, signal?: AbortSignal) => ModelResponse | Promise<ModelResponse>);

export class FakeModelClient implements ModelClient {
  readonly requests: ModelRequest[] = [];
  private readonly script: FakeScriptEntry[];

  constructor(script: FakeScriptEntry[]) {
    this.script = [...script];
  }

  get remaining(): number {
    return this.script.length;
  }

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

// Giao diện logger dùng chung; V1 sẽ thay noopLogger bằng JSONL logger.
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";

export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

/** Hàm rỗng cho logger mặc định. */
function noop(): void {
  // Cố ý rỗng; V1 sẽ thay bằng JSONL logger.
}

export const noopLogger: Logger = {
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
};

const REDACTED = "[REDACTED]";
const SENSITIVE_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, REDACTED],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [
    /\b(x-api-key|authorization|api[_-]?key|access[_-]?token)(["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi,
    `$1$2${REDACTED}`,
  ],
];

/**
 * Che bí mật trong chuỗi: thay giá trị env nhạy cảm (KEY/TOKEN/SECRET...) và các mẫu
 * khóa phổ biến như `sk-...`, `Bearer ...`, `x-api-key: ...`.
 */
export function redactSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let result = text;
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < 8 || !SENSITIVE_ENV_NAME.test(name)) {
      continue;
    }
    if (result.includes(value)) {
      result = result.split(value).join(REDACTED);
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/** Đệ quy che bí mật trong string/object/mảng để gắn vào log hoặc payload UI. */
export function redactValue(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === "string") {
    return redactSecrets(value, env);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, env));
  }
  if (typeof value === "object" && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = redactValue(entry, env);
    }
    return result;
  }
  return value;
}

/** Bọc một logger để tự động che bí mật trong message và metadata trước khi ghi. */
/** Logger ghi JSONL: mỗi dòng {ts, level, message, meta}, tự che bí mật trước khi ghi. */
export class JsonlLogger implements Logger {
  private readonly stream: WriteStream;
  private readonly env: NodeJS.ProcessEnv;

  /** Mở file log append (tự tạo thư mục cha). */
  constructor(options: { filePath: string; env?: NodeJS.ProcessEnv }) {
    this.env = options.env ?? process.env;
    mkdirSync(dirname(options.filePath), { recursive: true });
    this.stream = createWriteStream(options.filePath, { flags: "a", encoding: "utf8" });
  }

  /** Ghi một dòng JSON đã redaction. */
  private writeLine(level: string, message: string, meta?: unknown): void {
    const line: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      message: redactSecrets(message, this.env),
    };
    if (meta !== undefined) {
      line.meta = redactValue(meta, this.env);
    }
    this.stream.write(`${JSON.stringify(line)}\n`);
  }

  /** Log mức debug. */
  debug(message: string, meta?: unknown): void {
    this.writeLine("debug", message, meta);
  }

  /** Log mức info. */
  info(message: string, meta?: unknown): void {
    this.writeLine("info", message, meta);
  }

  /** Log mức warn. */
  warn(message: string, meta?: unknown): void {
    this.writeLine("warn", message, meta);
  }

  /** Log mức error. */
  error(message: string, meta?: unknown): void {
    this.writeLine("error", message, meta);
  }

  /** Đóng stream và chờ ghi hết dữ liệu xuống đĩa. */
  close(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.stream.end(() => resolve());
    });
  }
}

/** Bọc một logger để tự động che bí mật trong message và metadata trước khi ghi. */
export function withRedaction(logger: Logger, env: NodeJS.ProcessEnv = process.env): Logger {
  const cleanMeta = (meta: unknown): unknown => {
    if (typeof meta === "string") {
      return redactSecrets(meta, env);
    }
    return redactValue(meta, env);
  };
  return {
    /** Log mức debug sau khi che bí mật. */
    debug(message, meta) {
      logger.debug(redactSecrets(message, env), cleanMeta(meta));
    },
    /** Log mức info sau khi che bí mật. */
    info(message, meta) {
      logger.info(redactSecrets(message, env), cleanMeta(meta));
    },
    /** Log mức warn sau khi che bí mật. */
    warn(message, meta) {
      logger.warn(redactSecrets(message, env), cleanMeta(meta));
    },
    /** Log mức error sau khi che bí mật. */
    error(message, meta) {
      logger.error(redactSecrets(message, env), cleanMeta(meta));
    },
  };
}

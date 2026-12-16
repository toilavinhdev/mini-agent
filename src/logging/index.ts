export interface Logger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

function noop(): void {
  // Intentionally empty; replaced by the JSONL logger in V1.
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

export function withRedaction(logger: Logger, env: NodeJS.ProcessEnv = process.env): Logger {
  const cleanMeta = (meta: unknown): unknown => {
    if (typeof meta === "string") {
      return redactSecrets(meta, env);
    }
    return redactValue(meta, env);
  };
  return {
    debug(message, meta) {
      logger.debug(redactSecrets(message, env), cleanMeta(meta));
    },
    info(message, meta) {
      logger.info(redactSecrets(message, env), cleanMeta(meta));
    },
    warn(message, meta) {
      logger.warn(redactSecrets(message, env), cleanMeta(meta));
    },
    error(message, meta) {
      logger.error(redactSecrets(message, env), cleanMeta(meta));
    },
  };
}

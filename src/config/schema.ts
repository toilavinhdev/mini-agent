// Schema cấu hình: mọi object đều `.strict()` để từ chối field lạ.
import { z } from "zod";

export const actionClassSchema = z.enum(["read", "write", "exec", "network"]);
export type ActionClass = z.infer<typeof actionClassSchema>;

export const decisionSchema = z.enum(["allow", "ask", "deny"]);
export type PermissionDecision = z.infer<typeof decisionSchema>;

const urlSchema = z.string().refine((value) => URL.canParse(value), {
  message: "must be a valid URL",
});

// Giá theo model, đơn vị USD trên một triệu token.
const pricingSchema = z
  .object({
    inputPerMillionUsd: z.number().nonnegative(),
    outputPerMillionUsd: z.number().nonnegative(),
  })
  .strict();

const modelSchema = z
  .object({
    provider: z.string().min(1),
    baseUrl: urlSchema,
    name: z.string().min(1),
    apiKeyEnv: z.string().min(1),
    // Có thể đặt API key trực tiếp trong config user/project (đã gitignore/ngoài repo);
    // biến môi trường tên `apiKeyEnv` vẫn được ưu tiên hơn nếu có.
    apiKey: z.string().min(1).optional(),
    maxTokens: z.number().int().positive(),
    // Retry cho lỗi tạm thời của provider (mạng/quá tải/rate limit).
    maxRetries: z.number().int().nonnegative(),
    retryBaseDelayMs: z.number().int().positive(),
    retryMaxDelayMs: z.number().int().positive(),
    pricing: pricingSchema,
  })
  .strict();

// Giới hạn vận hành; timeout bash mặc định không được vượt timeout tối đa.
const limitsSchema = z
  .object({
    maxStepsPerTurn: z.number().int().positive(),
    maxCostPerTurnUsd: z.number().nonnegative(),
    maxCostPerSessionUsd: z.number().nonnegative(),
    maxTokensContext: z.number().int().positive(),
    maxToolOutputBytes: z.number().int().positive(),
    bashTimeoutMs: z.number().int().positive(),
    bashMaxTimeoutMs: z.number().int().positive(),
    repeatDetectionThreshold: z.number().int().positive(),
    maxGrepMatches: z.number().int().positive(),
    maxFindResults: z.number().int().positive(),
    maxListEntries: z.number().int().positive(),
  })
  .strict()
  .refine((limits) => limits.bashTimeoutMs <= limits.bashMaxTimeoutMs, {
    message: "bashTimeoutMs must not exceed bashMaxTimeoutMs",
    path: ["bashTimeoutMs"],
  });

// Rule permission: các field trong `match` kết hợp theo kiểu AND.
const permissionMatchSchema = z
  .object({
    actionClass: actionClassSchema.optional(),
    tool: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    commandPrefix: z.string().min(1).optional(),
  })
  .strict();

const permissionRuleSchema = z
  .object({
    match: permissionMatchSchema,
    decision: decisionSchema,
  })
  .strict();

const permissionsSchema = z
  .object({
    defaults: z
      .object({
        read: decisionSchema,
        write: decisionSchema,
        exec: decisionSchema,
        network: decisionSchema,
      })
      .strict(),
    rules: z.array(permissionRuleSchema),
  })
  .strict();

// Cấu hình gốc sau khi đã gộp các lớp và validate.
export const configSchema = z
  .object({
    model: modelSchema,
    limits: limitsSchema,
    permissions: permissionsSchema,
  })
  .strict();

export type Config = z.infer<typeof configSchema>;
export type PermissionRule = z.infer<typeof permissionRuleSchema>;
export type PermissionSettings = z.infer<typeof permissionsSchema>;
